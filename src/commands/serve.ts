import { type Command } from 'commander';
import dedent from 'dedent';
import { startMcpServer } from '@/mcp/server';

export function registerServeCommand(program: Command): void {
  program
    .command('serve')
    .description('Start LexQ as a server for AI agent integrations')
    .option('--mcp', 'Start as MCP (Model Context Protocol) server over stdio')
    .addHelpText(
      'after',
      dedent`

        Example:
          $ lexq serve --mcp

          Starts a stdio MCP server that exposes the full LexQ toolset for policy management.
          Used by Claude Desktop, Cursor, and other MCP clients that start a local server.

        Claude Desktop config (Claude menu in the menu bar > Settings > Developer > Edit Config):
          {
            "mcpServers": {
              "lexq": {
                "command": "npx",
                "args": ["-y", "@lexq/cli", "serve", "--mcp"]
              }
            }
          }
      `,
    )
    .action((opts) => {
      if (!opts.mcp) {
        console.error(
          'Error: --mcp flag is required.\n' +
            'Usage: lexq serve --mcp\n\n' +
            'Starts a stdio MCP server for Claude Desktop, Cursor, and other MCP clients that start a local server.',
        );
        process.exit(1);
      }

      startMcpServer();
    });
}
