import { type Command } from 'commander';
import dedent from 'dedent';
import { saveConfig, deleteConfig, loadConfig, getConfigPath } from '@/lib/config';
import { apiRequest, notAuthenticated } from '@/lib/api-client';
import { exit } from '@/lib/exit';
import { printDone, printJson, printError } from '@/lib/output';
import { readLine } from '@/lib/prompt';
import type { WhoAmIResponse } from '@/types/auth';

export function registerAuthCommands(program: Command): void {
  const auth = program
    .command('auth')
    .description('Manage authentication')
    .addHelpText(
      'after',
      dedent`

        Commands:
          login     Save your API key locally
          logout    Remove stored credentials
          whoami    Verify authentication and show account info

        Getting Started:
          1. Create an API key with the Manage scope in the LexQ Console (Management → API Keys).
             An "Execute only" key is for the execution API and does not work with this CLI.
          2. Run: lexq auth login
          3. Verify: lexq auth whoami
      `,
    );

  // ── login ──
  auth
    .command('login')
    .description('Authenticate with your LexQ API key')
    .addHelpText(
      'after',
      dedent`

        Example:
          $ lexq auth login
          Enter your API Key: lexq_us_****
          {
            "message": "API key saved to /Users/you/.lexq/config.json"
          }

        Without a terminal, the key is the first line of stdin:
          $ lexq auth login < key.txt
      `,
    )
    .action(async () => {
      try {
        const { format, dryRun } = program.opts();
        if (dryRun) {
          printDone(
            format,
            `Nothing was saved. Without --dry-run, this command saves the key you enter to ${getConfigPath()}.`,
          );
          return;
        }
        const line = await readLine('Enter your API Key: ');
        if (line === null) throw new Error('No API key was given. Nothing was saved.');
        const apiKey = line.trim();
        if (!apiKey) throw new Error('API key cannot be empty.');

        saveConfig({ apiKey });
        printDone(format, `API key saved to ${getConfigPath()}`);
        if (format === 'table') console.log('  Run "lexq auth whoami" to verify.');
      } catch (error) {
        printError(error);
        await exit(1);
      }
    });

  // ── logout ──
  auth
    .command('logout')
    .description('Remove stored credentials')
    .action(async () => {
      try {
        const { format, dryRun } = program.opts();
        if (dryRun) {
          printDone(
            format,
            `Nothing was removed. Without --dry-run, this command deletes ${getConfigPath()}.`,
          );
          return;
        }
        deleteConfig();
        printDone(format, 'Credentials removed.');
      } catch (error) {
        printError(error);
        await exit(1);
      }
    });

  // ── whoami ──
  auth
    .command('whoami')
    .description('Show current authentication info')
    .addHelpText(
      'after',
      dedent`

        Example:
          $ lexq auth whoami
          { "tenantId": "abc-123", "userId": "...", "role": "API_ADMIN", "tenantTimezone": "Asia/Seoul", "apiKey": "lexq****abcd", "baseUrl": "https://api.lexq.io/api/v1/partners" }
      `,
    )
    .action(async () => {
      try {
        const globalOpts = program.opts();
        const config = loadConfig();

        // Precedence: --api-key flag over the stored config.
        const apiKey = (globalOpts.apiKey as string | undefined) ?? config.apiKey;
        const baseUrl = (globalOpts.baseUrl as string | undefined) ?? config.baseUrl;

        if (!apiKey) throw notAuthenticated();

        const info = await apiRequest<WhoAmIResponse>('GET', 'whoami', {
          apiKey,
          baseUrl,
          dryRun: globalOpts.dryRun,
          verbose: globalOpts.verbose,
        });

        const masked =
          apiKey.length > 8
            ? apiKey.substring(0, 4) + '****' + apiKey.substring(apiKey.length - 4)
            : '****';

        printJson({
          ...info,
          apiKey: masked,
          baseUrl,
        });
      } catch (error) {
        printError(error);
        await exit(1);
      }
    });
}
