import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { PACKAGE_VERSION } from '../version.js';
import {
  createDecruxMcpServer,
  type DecruxMcpServerOptions,
} from './server.js';

export {
  createDecruxMcpServer,
  type DecruxMcpServerOptions,
  type McpProviderBundle,
} from './server.js';

/**
 * Starts the decrux MCP server over stdio.
 * All diagnostic output is strictly written to stderr so stdout remains clean for JSON-RPC frames.
 */
export async function startMcpStdioServer(
  options: DecruxMcpServerOptions = {},
): Promise<void> {
  const server = createDecruxMcpServer(options);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stderr.write(`decrux MCP server listening on stdio (v${PACKAGE_VERSION})\n`);
}
