import { Command } from 'commander';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { registerAuthCommands } from './commands/auth';
import { registerStatusCommand } from './commands/status';
import { registerGroupCommands } from './commands/groups';
import { registerVersionCommands } from './commands/versions';
import { registerRuleCommands } from './commands/rules';
import { registerFactCommands } from './commands/facts';
import { registerDeployCommands } from './commands/deploy';
import { registerAnalyticsCommands } from './commands/analytics';
import { registerVerifyCommands } from './commands/verify';
import { registerProfileCommands } from './commands/profile';
import { registerHistoryCommands } from './commands/history';
import { registerReplayCommands } from './commands/replay';
import { registerProvenanceCommands } from './commands/provenance';
import { registerLogCommands } from './commands/logs';
import { registerWebhookSubscriptionCommands } from './commands/webhook-subscriptions';
import { registerServeCommand } from './commands/serve';
import { registerDomainTemplateCommands } from '@/commands/domain-templates';
import { OUTPUT_FORMATS, parseOutputFormat } from '@/lib/output';

const __dirname = dirname(fileURLToPath(import.meta.url));

function getVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf-8'));
    return pkg.version;
  } catch {
    return '0.0.0';
  }
}

export function createCli(): Command {
  const program = new Command();

  program
    .name('lexq')
    .description(
      'Command-line interface for the LexQ Decision Operations Platform. Manage policies, run Impact Simulation, and deploy from your terminal.',
    )
    .version(getVersion(), '-V, --version')
    .option(
      '--format <format>',
      `How results are printed: ${OUTPUT_FORMATS.join(' or ')}`,
      parseOutputFormat,
      'json',
    )
    .option('--api-key <key>', 'Override stored API key')
    .option(
      '--base-url <url>',
      'Override API base URL — must include the API prefix, e.g. https://api.lexq.io/api/v1/partners',
    )
    .option('--dry-run', 'Preview the HTTP request without executing')
    .option('--verbose', 'Show URL, status and duration per request')
    .option('--no-color', 'Disable colored output');

  // M1: Auth & Infrastructure
  registerAuthCommands(program);
  registerStatusCommand(program);

  // M1+: Policy Groups (CRUD + A/B Test)
  registerGroupCommands(program);

  // M2: Versions, Rules, Facts
  registerVersionCommands(program);
  registerRuleCommands(program);
  registerFactCommands(program);

  // Domain Templates: industry starter packs
  registerDomainTemplateCommands(program);

  // M3: Deployment & Analytics
  registerDeployCommands(program);
  registerAnalyticsCommands(program);
  registerVerifyCommands(program);
  registerProfileCommands(program);

  // M3+: Execution History, Failure Logs
  registerHistoryCommands(program);
  registerReplayCommands(program);
  registerProvenanceCommands(program);
  registerLogCommands(program);

  // M4: Platform Event Webhooks
  registerWebhookSubscriptionCommands(program);

  // M7: MCP Server
  registerServeCommand(program);

  return program;
}
