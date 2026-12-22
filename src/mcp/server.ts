import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { McpServer } from '@modelcontextprotocol/server';
import { createCallApiFromConfig, type ServeOptions } from './tools/_shared';
import { registerLocalTools } from './local-tools';
import { registerAllTools, SERVER_INFO, SERVER_INSTRUCTIONS } from './register';

const __dirname = dirname(fileURLToPath(import.meta.url));

function getVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf-8'));
    return pkg.version as string;
  } catch {
    return '0.1.0';
  }
}

/**
 * Starts the stdio MCP server.
 *
 * `serveStdio` decides the protocol era from the opening exchange and pins the connection to
 * it. Wiring a `StdioServerTransport` by hand instead, as this did before, only ever serves
 * 2025: the version is negotiated during `initialize` against a fixed list, and 2026-07-28 is
 * not in it. A 2026 client got no error from that, only a 2025 answer without the response
 * envelope it expects.
 *
 * One factory serves both eras. Tools are registered once, so the two cannot drift.
 *
 * registerLocalTools adds the tools that read this machine's files. The hosted server
 * registers registerAllTools alone, so they exist only here.
 *
 * `legacy` stays at its default of `'serve'`. The clients that run this today speak 2025.
 */
export function startMcpServer(options: ServeOptions): void {
  const version = getVersion();
  const callApi = createCallApiFromConfig(options);

  serveStdio(
    () => {
      const server = new McpServer(
        { ...SERVER_INFO, version },
        { instructions: SERVER_INSTRUCTIONS },
      );
      registerAllTools(server, callApi);
      registerLocalTools(server, options);
      return server;
    },
    {
      /* stdout carries the protocol. Anything written there that is not a JSON-RPC message
         breaks the client's parser, so this goes to stderr — the only channel a stdio server
         can report on. Without it a transport that fails to start does so silently. */
      onerror: (error) => {
        console.error('[lexq mcp]', error.message);
      },
    },
  );
}
