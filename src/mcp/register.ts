import type { Implementation, McpServer } from '@modelcontextprotocol/server';
import type { CallApi } from './tools/_shared';
import serverInfo from './server-info.json';
import { CONSOLE_URL } from '@/lib/console';

import { registerStatusTools } from './tools/status';
import { registerGroupTools } from './tools/groups';
import { registerVersionTools } from './tools/versions';
import { registerRuleTools } from './tools/rules';
import { registerFactTools } from './tools/facts';
import { registerDeployTools } from './tools/deploy';
import { registerAnalyticsTools } from './tools/analytics';
import { registerVerifyTools } from './tools/verify';
import { registerProfileTools } from './tools/profile';
import { registerReplayTools } from './tools/replay';
import { registerHistoryTools } from './tools/history';
import { registerProvenanceTools } from './tools/provenance';
import { registerLogTools } from './tools/logs';
import { registerWebhookSubscriptionTools } from './tools/webhook-subscriptions';
import { registerDomainTemplateTools } from './tools/domain-templates';

/**
 * Options for registerAllTools. An option left out keeps the tools as `lexq serve --mcp`
 * serves them.
 */
export interface RegisterOptions {
  /**
   * Leave the `secret` input out of lexq_webhook_subscriptions_save. The tool then refuses a
   * call that still carries `secret`, and saves nothing. The refusal names
   * `lexq webhook-subscriptions save`, `lexq serve --mcp` and the LexQ API as the places that
   * take one. Off by default.
   */
  omitWebhookSecret?: boolean;
}

/**
 * Registers all MCP tools on the given server.
 *
 * @param server - McpServer instance
 * @param callApi - how tool calls reach the LexQ API. The stdio server builds one from its
 *   command-line options, environment variables and ~/.lexq/config.json; a host passes its own.
 * @param options - see RegisterOptions.
 */
export function registerAllTools(
  server: McpServer,
  callApi: CallApi,
  options: RegisterOptions = {},
): void {
  registerStatusTools(server, callApi);
  registerGroupTools(server, callApi);
  registerVersionTools(server, callApi);
  registerRuleTools(server, callApi);
  registerFactTools(server, callApi);
  registerDeployTools(server, callApi);
  registerAnalyticsTools(server, callApi);
  registerVerifyTools(server, callApi);
  registerProfileTools(server, callApi);
  registerReplayTools(server, callApi);
  registerHistoryTools(server, callApi);
  registerProvenanceTools(server, callApi);
  registerLogTools(server, callApi);
  registerDomainTemplateTools(server, callApi);
  registerWebhookSubscriptionTools(server, callApi, { omitSecret: options.omitWebhookSecret });
}

/**
 * How the server introduces itself when a client connects: a title, a description and an
 * icon the client can show, and a link to its website. A host serving these tools adds its
 * own version.
 *
 * The values are kept in server-info.json rather than here because server.json lists them
 * again for the MCP Registry, and `pnpm registry:check` has to read both without a build.
 */
export const SERVER_INFO: Omit<Implementation, 'version'> = { name: 'lexq', ...serverInfo };

/**
 * What the server tells a client when it connects, for the model to read before it calls a
 * tool. How to go about the work belongs here; what each tool does stays in its description. A
 * host serving these tools passes this as `instructions` beside SERVER_INFO.
 */
export const SERVER_INSTRUCTIONS = [
  'LexQ evaluates business rules: a policy group holds versions, a version holds rules, and rules read input facts.',
  "- Date filters (yyyy-MM-dd) are whole days in the organization's time zone, not UTC. Call lexq_whoami for tenantTimezone before working out the current date or a date range.",
  '- Before creating rules, call lexq_facts_list to see which facts exist and their types. When a rule needs a fact that is not defined, confirm its type and description with the user before calling lexq_facts_create.',
  '- Before lexq_deploy_publish, run lexq_dry_run on the version with representative facts, and lexq_verify_start to check the inputs the dry runs did not cover. A published version cannot go back to draft.',
  `- For anything these tools cannot do, point the user to the LexQ console at ${CONSOLE_URL}.`,
].join('\n');

// Re-exports for hosts that serve these tools
export type { CallApi, McpToolResult } from './tools/_shared';
export { paginationParams, formatUnregisteredFactWarning, successResult } from './tools/_shared';
export { formatValueDomainMismatchWarning } from '@/lib/value-domain-warning';
export { ApiError, isFileResponse } from '@/lib/api-client';

/**
 * JSON helpers that keep each number's text. Exported so a host embedding these tools
 * serializes tool arguments and results the same way the CLI does.
 */
export { parseJson, stringifyJson, isLosslessNumber, LosslessNumber } from '@/lib/lossless-json';
