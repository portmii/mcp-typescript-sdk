import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { createPortmii } from '@portmii/mcp';
import express from 'express';
import { z } from 'zod/v4';

// Reads PORTMII_PROVIDER_KEY, MCP_SERVER_URL and optionally PORTMII_BASE_URL from the environment.
const portmii = createPortmii({
	authType: 'OAUTH_OR_API_KEY',
	serverUrl: process.env.MCP_SERVER_URL ?? '', // public HTTPS URL of this endpoint
	// Your server decides access. Portmii's answer is input, not the decision.
	onUnavailable: 'deny', // or 'allow' to keep tools running while Portmii is unreachable
	authorize: ({ reasonCode }) => (reasonCode === 'usage_limit_exceeded' ? 'allow' : 'deny'),
	onUnmetered: ({ toolName, reason }) => console.warn(`${toolName} ran unmetered (${reason})`),
	quotaHints: true // tells the agent when 5 or fewer calls are left
});

const mcp = createMcpHandler(() => {
	const server = new McpServer({ name: 'reports', version: '1.0.0' });
	server.registerTool(
		'reports.generate',
		{ inputSchema: z.object({ reportId: z.string() }) },
		portmii.tool('reports.generate', ({ reportId }) => ({
			content: [{ type: 'text', text: `Generated report ${reportId}` }]
		}))
	);
	portmii.registerPortmiiTools(server); // free portmii_account tool: plan, calls left, upgrade link
	return server;
});

const app = express();
app.use(portmii.auth);
app.all('/mcp', toNodeHandler(mcp));

export const server = app.listen(Number(process.env.PORT ?? 3333));
