/**
 * Free tools Portmii runs for the provider's customers. Portmii owns the logic and the agent text;
 * this list owns the MCP surface. A new tool is one entry here plus its handler in Portmii.
 *
 * A tool with arguments sets `inputSchema` to a `z.object({...})` from `zod/v4`: official MCP SDK v1 and v2 both
 * accept it, show it to the agent and validate the call. The first such tool adds `zod` (`^3.25 || ^4.0`) as a peer
 * dependency. Portmii checks the input again against the tool's own type and drops unknown fields.
 */
export type PortmiiToolDefinition = { name: string; description: string; inputSchema?: object };

export const PORTMII_TOOLS = [
	{
		name: 'account',
		description:
			"Shows the user's plan, the tool calls left in the current period and where to upgrade. Calling this tool does not use up a tool call from the quota."
	}
] as const satisfies readonly PortmiiToolDefinition[];

export type PortmiiToolName = (typeof PORTMII_TOOLS)[number]['name'];
