import { randomUUID } from 'node:crypto';
import { customerAuth, PortmiiAuth, type CustomerAuth } from './internal/auth.js';
import {
	agentHintMessage,
	invalidResponse,
	isDenial,
	isRecord,
	isUnavailable,
	PortmiiHttpClient
} from './internal/http.js';
import { PortmiiError } from './portmii-error.js';
import { PORTMII_TOOLS, type PortmiiToolDefinition, type PortmiiToolName } from './portmii-tools.js';
import type { PortmiiConfig, PortmiiMiddleware, PortmiiToolContext } from './types.js';

type ProtectedToolHandler<Input, Output, Context extends PortmiiToolContext> = {
	(input: Input, context: Context): Promise<Output>;
	(context: PortmiiToolContext): Promise<Output>;
};

type PortmiiToolResult = {
	content: [{ type: 'text'; text: string }];
	structuredContent: Record<string, unknown>;
};

/** The part of an official MCP SDK v1 or v2 `McpServer` that `registerPortmiiTools` uses. */
export type PortmiiToolServer = {
	registerTool(
		name: string,
		// `never`: v1 wants a Zod schema, v2 a Standard Schema; a `zod/v4` object is both, so only the value is passed on.
		config: { description: string; inputSchema?: never },
		// MCP passes (input, context) when the tool has an input schema, otherwise (context).
		callback: (...args: [unknown, PortmiiToolContext] | [PortmiiToolContext]) => Promise<PortmiiToolResult>
	): unknown;
};

/** Create with `createPortmii()`. */
export class Portmii {
	/** Node/Express middleware: serves OAuth discovery and authenticates requests to the MCP endpoint. */
	readonly auth: PortmiiMiddleware;
	private readonly config: PortmiiConfig;
	private readonly http: PortmiiHttpClient;

	constructor(config: PortmiiConfig) {
		if (!['OAUTH', 'API_KEY', 'OAUTH_OR_API_KEY'].includes(config.authType)) {
			throw new PortmiiError('authType must be OAUTH, API_KEY or OAUTH_OR_API_KEY', { code: 'INVALID_CONFIG' });
		}
		// No default: the provider, not Portmii, decides whether tools run while Portmii is unreachable.
		if (config.onUnavailable !== 'deny' && config.onUnavailable !== 'allow') {
			throw new PortmiiError("onUnavailable must be 'deny' or 'allow'", { code: 'INVALID_CONFIG' });
		}
		const providerKey = config.providerKey ?? process.env.PORTMII_PROVIDER_KEY;
		if (typeof providerKey !== 'string' || !providerKey.trim()) {
			throw new PortmiiError('Portmii provider key is required (providerKey or PORTMII_PROVIDER_KEY)', {
				code: 'INVALID_CONFIG'
			});
		}
		this.config = config;
		this.http = new PortmiiHttpClient({ ...config, providerKey });
		this.auth = new PortmiiAuth(config.authType, config.serverUrl, this.http).middleware;
	}

	/**
	 * Wraps an MCP tool callback. Each call is authorized and metered by Portmii:
	 * usage is reserved before `handler` runs, committed on success and released on failure.
	 * If Portmii denies or is unavailable, `authorize` or `onUnavailable` decides whether `handler` runs unmetered.
	 *
	 * `structuredHint: true` also puts the quota hint into `structuredContent.portmiiHint`, for clients that show the
	 * model only `structuredContent`. A tool with an `outputSchema` must declare that field as an optional string,
	 * otherwise MCP clients reject the result of an already metered call.
	 */
	tool<Input = PortmiiToolContext, Output = unknown, Context extends PortmiiToolContext = PortmiiToolContext>(
		toolName: string,
		handler: (input: Input, context: Context) => Output | Promise<Output>,
		options: { structuredHint?: boolean } = {}
	): ProtectedToolHandler<Input, Output, Context> {
		if (!toolName.trim()) throw new PortmiiError('Tool name is required', { code: 'INVALID_CONFIG' });
		return async (...args: [Input, Context] | [PortmiiToolContext]) => {
			// MCP supplies either (input, context) or (context), depending on the tool's schema.
			const { auth, signal } = this.customerAuthFromContext(args.length === 2 ? args[1] : args[0]);
			return this.run(
				toolName,
				auth,
				signal,
				() => handler(...(args as Parameters<typeof handler>)),
				options.structuredHint === true
			);
		};
	}

	/**
	 * Registers Portmii's free tools (named `portmii_<name>`, e.g. `portmii_account`) on an official MCP SDK server.
	 * They never count against the customer's quota. New Portmii tools appear after an SDK update unless `only` is set.
	 */
	registerPortmiiTools(server: PortmiiToolServer, options: { only?: readonly PortmiiToolName[] } = {}): void {
		const names: readonly string[] = options.only ?? PORTMII_TOOLS.map((tool) => tool.name);
		for (const name of names) {
			const tool: PortmiiToolDefinition | undefined = PORTMII_TOOLS.find((candidate) => candidate.name === name);
			if (!tool) throw new PortmiiError(`Unknown Portmii tool: ${name}`, { code: 'INVALID_CONFIG' });
			const { name: toolName, description, inputSchema } = tool;
			server.registerTool(
				`portmii_${toolName}`,
				inputSchema === undefined ? { description } : { description, inputSchema: inputSchema as never },
				(...args) =>
					args.length === 2 ? this.callPortmiiTool(toolName, args[1], args[0]) : this.callPortmiiTool(toolName, args[0])
			);
		}
	}

	private async callPortmiiTool(
		name: string,
		context: PortmiiToolContext,
		input?: unknown
	): Promise<PortmiiToolResult> {
		const { auth, signal } = this.customerAuthFromContext(context);
		signal?.throwIfAborted();
		const result = await this.http.post(
			`/v1/mcp/runtime/portmii-tools/${encodeURIComponent(name)}`,
			// Portmii validates the input against the tool's type and drops fields it does not know.
			isRecord(input) ? { ...auth, input } : { ...auth },
			randomUUID(),
			signal
		);
		if (!isRecord(result) || typeof result.message !== 'string' || !isRecord(result.data)) throw invalidResponse();
		// Some clients (such as Claude Code) show the model only `structuredContent`, so the text must be in both.
		return {
			content: [{ type: 'text', text: result.message }],
			structuredContent: { message: result.message, ...result.data }
		};
	}

	/** Customer credential and cancellation signal of one tool call; rejects a credential type `authType` disables. */
	private customerAuthFromContext(context: PortmiiToolContext): {
		auth: CustomerAuth;
		signal: AbortSignal | undefined;
	} {
		const auth = customerAuth(context.authInfo?.token ?? context.http?.authInfo?.token);
		const oauthDisabled = 'accessToken' in auth && this.config.authType === 'API_KEY';
		const apiKeyDisabled = 'customerCredential' in auth && this.config.authType === 'OAUTH';
		if (oauthDisabled || apiKeyDisabled) {
			throw new PortmiiError('Customer authentication method is not enabled', { code: 'ACCESS_DENIED' });
		}
		return { auth, signal: context.signal ?? context.mcpReq?.signal };
	}

	private async run<Output>(
		toolName: string,
		auth: CustomerAuth,
		signal: AbortSignal | undefined,
		execute: () => Output | Promise<Output>,
		structuredHint: boolean
	): Promise<Output> {
		// Protocol request IDs are client-controlled and may repeat across customers and sessions.
		const requestId = randomUUID();
		signal?.throwIfAborted();

		let reservation: unknown;
		try {
			reservation = await this.http.post(
				'/v1/mcp/runtime/usage/reservations',
				{ ...auth, tool: toolName },
				requestId,
				signal
			);
		} catch (error) {
			if (signal?.aborted) throw error;
			// Portmii's answer is only input; the provider decides whether the tool runs unmetered.
			const unavailable = isUnavailable(error);
			const access = unavailable
				? this.config.onUnavailable
				: isDenial(error)
					? await this.config.authorize?.({
							toolName,
							reasonCode: error.reasonCode,
							...(error.grant ? { grant: error.grant } : {})
						})
					: undefined;
			if (access !== 'allow') throw error;
			await this.config.onUnmetered?.({ toolName, reason: unavailable ? 'unavailable' : 'authorized' });
			return execute();
		}
		if (
			!isRecord(reservation) ||
			typeof reservation.reservationId !== 'string' ||
			!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(reservation.reservationId) ||
			reservation.status !== 'RESERVED' ||
			typeof reservation.expiresAt !== 'string' ||
			!(Date.parse(reservation.expiresAt) > Date.now())
		) {
			throw invalidResponse();
		}
		const reservationPath = `/v1/mcp/runtime/usage/reservations/${encodeURIComponent(reservation.reservationId)}`;

		let result: Output;
		try {
			signal?.throwIfAborted();
			result = await execute();
		} catch (cause) {
			// Release is best effort; preserve the handler's original error.
			await this.http
				.post(`${reservationPath}/release`, { outcome: signal?.aborted ? 'canceled' : 'tool_error' }, requestId)
				.catch(() => undefined);
			throw cause;
		}

		// Completed work must be committed even when the client has disconnected.
		const committed = await this.http.post(`${reservationPath}/commit`, {}, requestId);
		if (
			!isRecord(committed) ||
			committed.status !== 'COMMITTED' ||
			committed.reservationId !== reservation.reservationId
		) {
			throw invalidResponse();
		}
		const hint = this.config.quotaHints ? agentHintMessage(reservation.quotaHint) : undefined;
		if (hint && isRecord(result) && Array.isArray(result.content)) {
			const content: unknown[] = result.content;
			return {
				...result,
				content: [...content, { type: 'text', text: hint }],
				...(structuredHint && isRecord(result.structuredContent)
					? { structuredContent: { ...result.structuredContent, portmiiHint: hint } }
					: {})
			};
		}
		return result;
	}
}

export function createPortmii(config: PortmiiConfig): Portmii {
	return new Portmii(config);
}
