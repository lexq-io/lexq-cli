import { type Command } from 'commander';
import dedent from 'dedent';
import { apiRequest, apiRequestWithMeta } from '@/lib/api-client';
import { parseJson } from '@/lib/lossless-json';
import { exit } from '@/lib/exit';
import {
  printDone,
  printJson,
  printTable,
  printError,
  printUnregisteredFactsWarning,
  type OutputFormat,
} from '@/lib/output';
import { confirm } from '@/lib/prompt';
import type {
  PolicyRuleSummary,
  PolicyRuleDetail,
  CreateRuleRequest,
  UpdateRuleRequest,
  ReorderRulesRequest,
} from '@/types/rules';
import { ConflictResolutionMode, ValueType } from '@/types/enums';
import { apiPath } from '@/lib/api-path';

export function registerRuleCommands(program: Command): void {
  const rules = program
    .command('rules')
    .description('Manage policy rules')
    .addHelpText(
      'after',
      dedent`

        Rules define condition → action pairs within a version.
        They are evaluated in priority order (lower number = higher priority).

        Commands:
          list      List rules in a version
          get       Get rule detail
          create    Add a new rule to a DRAFT version
          update    Modify a rule in a DRAFT version
          delete    Remove a rule from a DRAFT version
          reorder   Change rule priorities (drag & drop equivalent)
          toggle    Enable or disable a rule

        Only DRAFT versions allow rule modifications.
      `,
    );

  // ── list ──
  rules
    .command('list')
    .description('List rules for a policy version')
    .requiredOption('--group-id <groupId>', 'Policy group ID')
    .requiredOption('--version-id <versionId>', 'Policy version ID')
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();
        const format: OutputFormat = globalOpts.format ?? 'json';

        const data = await apiRequest<PolicyRuleSummary[]>(
          'GET',
          apiPath`policy-groups/${opts.groupId}/versions/${opts.versionId}/rules`,
          {
            apiKey: globalOpts.apiKey,
            baseUrl: globalOpts.baseUrl,
            dryRun: globalOpts.dryRun,
            verbose: globalOpts.verbose,
          },
        );

        if (format === 'table') {
          printTable(
            ['ID', 'Name', 'Priority', 'Conditions', 'Actions', 'Enabled'],
            data.map((r) => [
              r.id,
              r.name,
              String(r.priority),
              String(r.totalConditionCount),
              String(r.totalActionCount),
              r.isEnabled ? '✓' : '✗',
            ]),
            { truncate: 24, except: 'ID' },
          );
          console.log(`\n${data.length} total`);
        } else {
          printJson(data);
        }
      } catch (error) {
        printError(error);
        await exit(1);
      }
    });

  // ── get ──
  rules
    .command('get')
    .description('Get a rule by ID')
    .requiredOption('--group-id <groupId>', 'Policy group ID')
    .requiredOption('--version-id <versionId>', 'Policy version ID')
    .requiredOption('--id <ruleId>', 'Rule ID')
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();
        const data = await apiRequest<PolicyRuleDetail>(
          'GET',
          apiPath`policy-groups/${opts.groupId}/versions/${opts.versionId}/rules/${opts.id}`,
          {
            apiKey: globalOpts.apiKey,
            baseUrl: globalOpts.baseUrl,
            dryRun: globalOpts.dryRun,
            verbose: globalOpts.verbose,
          },
        );
        printJson(data);
      } catch (error) {
        printError(error);
        await exit(1);
      }
    });

  // ── create ──
  rules
    .command('create')
    .description('Create a new rule')
    .requiredOption('--group-id <groupId>', 'Policy group ID')
    .requiredOption('--version-id <versionId>', 'Policy version ID')
    .requiredOption('--json <body>', 'Request body as JSON string')
    .addHelpText(
      'after',
      dedent`

        Example:
          $ lexq rules create --group-id <gid> --version-id <vid> --json '{
              "name": "VIP 20% Discount",
              "condition": {
                "type": "SINGLE",
                "field": "customerTier",
                "operator": "EQUALS",
                "value": "VIP",
                "valueType": "STRING"
              },
              "actions": [
                { "type": "MUTATE_FACT", "parameters": { "targetVar": "paymentAmount", "operator": "SUB", "method": "PERCENTAGE", "operand": 20 } }
              ]
            }'

        Condition Operators (by fact type):
          STRING        EQUALS, NOT_EQUALS, CONTAINS, IN, NOT_IN
          NUMBER        EQUALS, NOT_EQUALS, GREATER_THAN, GREATER_THAN_OR_EQUAL,
                        LESS_THAN, LESS_THAN_OR_EQUAL, IN, NOT_IN
          BOOLEAN       EQUALS, NOT_EQUALS
          LIST_STRING   HAS_ANY, HAS_ALL, HAS_NONE
          LIST_NUMBER   HAS_ANY, HAS_ALL, HAS_NONE

          Using an operator outside its fact type is rejected by the server.

        List-typed facts (HAS_*) — the value is always an array:
          HAS_ANY    fact has at least one of the given values
          HAS_ALL    fact has all of the given values
          HAS_NONE   fact has none of the given values

          Example:
            { "type": "SINGLE", "field": "userTags", "operator": "HAS_ANY",
              "value": ["VIP", "GOLD"], "valueType": "LIST_STRING" }

          CONTAINS is substring match on STRING facts, not list membership.
          IN is the mirror of HAS_*: scalar fact, list value.

        Action Types:
          MUTATE_FACT   { targetVar, operator, method, operand, refVar?, rounding? }
          SET_FACT      { targetVar, value }
          BLOCK         { reason? }

          refVar is the percentage base and is optional — omit to use targetVar itself.
          It is only valid in PERCENTAGE × {ASSIGN, ADD, SUB}.

        Value Types: ${ValueType.join(', ')}

        Mutex (optional — rule-level conflict resolution):
          mutexGroup       string    Logical grouping key (e.g., "best-discount")
          mutexMode        string    ${ConflictResolutionMode.join(' | ')}  [default: EXCLUSIVE with a mutexGroup; always NONE without one]
          mutexStrategy    string    HIGHEST_PRIORITY (currently the only value)
          mutexLimit       number    Max rules to fire in MAX_N mode (optional; 2 when omitted on create)

          Rules with the same mutexGroup compete within a version and, in a composite call (one
          request that runs several policy groups), across those groups. They must have the same
          mutexMode, mutexStrategy, and mutexLimit. A mismatch fails with P-012: within a version
          when you save the rule, and across policy groups when you deploy the version, roll back
          to it, or start an A/B test with it.

          A rule with a mutexGroup and mutexMode NONE is rejected (P-067).

        priority is auto-assigned (appended last). Use 'lexq rules reorder' to change order.
      `,
    )
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();
        const body = parseJson(opts.json) as CreateRuleRequest;
        const { data, meta } = await apiRequestWithMeta<PolicyRuleDetail>(
          'POST',
          apiPath`policy-groups/${opts.groupId}/versions/${opts.versionId}/rules`,
          {
            apiKey: globalOpts.apiKey,
            baseUrl: globalOpts.baseUrl,
            dryRun: globalOpts.dryRun,
            verbose: globalOpts.verbose,
            body,
          },
        );
        printJson(data);
        printUnregisteredFactsWarning(meta?.unregisteredFacts ?? []);
      } catch (error) {
        printError(error);
        await exit(1);
      }
    });

  // ── update ──
  rules
    .command('update')
    .description('Update a rule')
    .requiredOption('--group-id <groupId>', 'Policy group ID')
    .requiredOption('--version-id <versionId>', 'Policy version ID')
    .requiredOption('--id <ruleId>', 'Rule ID')
    .requiredOption('--json <body>', 'Request body as JSON string')
    .addHelpText(
      'after',
      dedent`

        Same fields as create. Only provided fields are changed. Only DRAFT versions can be modified.
        Adding a mutexGroup to a rule without one also sets mutexMode to EXCLUSIVE unless the request sends mutexMode.
        Changing an existing mutexGroup to another key keeps the saved mutexMode. A request that changes the mutexGroup or mutexMode and
        leaves the rule with a mutexGroup and mutexMode NONE fails with P-067.

        Example:
          $ lexq rules update --group-id <gid> --version-id <vid> --id <rid> --json '{
              "name": "VIP 25% Discount",
              "actions": [
                { "type": "MUTATE_FACT", "parameters": { "targetVar": "paymentAmount", "operator": "SUB", "method": "PERCENTAGE", "operand": 25 } }
              ]
            }'
      `,
    )
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();
        const body = parseJson(opts.json) as UpdateRuleRequest;
        const { data, meta } = await apiRequestWithMeta<PolicyRuleDetail>(
          'PUT',
          apiPath`policy-groups/${opts.groupId}/versions/${opts.versionId}/rules/${opts.id}`,
          {
            apiKey: globalOpts.apiKey,
            baseUrl: globalOpts.baseUrl,
            dryRun: globalOpts.dryRun,
            verbose: globalOpts.verbose,
            body,
          },
        );
        printJson(data);
        printUnregisteredFactsWarning(meta?.unregisteredFacts ?? []);
      } catch (error) {
        printError(error);
        await exit(1);
      }
    });

  // ── delete ──
  rules
    .command('delete')
    .description('Delete a rule')
    .requiredOption('--group-id <groupId>', 'Policy group ID')
    .requiredOption('--version-id <versionId>', 'Policy version ID')
    .requiredOption('--id <ruleId>', 'Rule ID')
    .option('--force', 'Skip confirmation prompt')
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();

        await confirm(`Delete rule ${opts.id}?`, opts.force || globalOpts.dryRun);

        await apiRequest<void>(
          'DELETE',
          apiPath`policy-groups/${opts.groupId}/versions/${opts.versionId}/rules/${opts.id}`,
          {
            apiKey: globalOpts.apiKey,
            baseUrl: globalOpts.baseUrl,
            dryRun: globalOpts.dryRun,
            verbose: globalOpts.verbose,
          },
        );
        printDone(globalOpts.format, `Rule ${opts.id} deleted.`);
      } catch (error) {
        printError(error);
        await exit(1);
      }
    });

  // ── reorder ──
  rules
    .command('reorder')
    .description('Reorder rules by priority (drag & drop equivalent)')
    .requiredOption('--group-id <groupId>', 'Policy group ID')
    .requiredOption('--version-id <versionId>', 'Policy version ID')
    .requiredOption('--rule-ids <ids>', 'Comma-separated rule IDs in desired order')
    .addHelpText(
      'after',
      dedent`

        Assigns priority 1, 2, 3, ... to rules in the order given (1-based, 1...N continuous).

        Example:
          $ lexq rules reorder --group-id <gid> --version-id <vid> --rule-ids "id3,id1,id2"

          Result: id3 → priority 1, id1 → priority 2, id2 → priority 3
      `,
    )
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();
        const ruleIds = (opts.ruleIds as string).split(',').map((id: string) => id.trim());

        const body: ReorderRulesRequest = {
          rules: ruleIds.map((ruleId, index) => ({
            ruleId,
            priority: index + 1,
          })),
        };

        await apiRequest<void>(
          'PATCH',
          apiPath`policy-groups/${opts.groupId}/versions/${opts.versionId}/rules/reorder`,
          {
            apiKey: globalOpts.apiKey,
            baseUrl: globalOpts.baseUrl,
            dryRun: globalOpts.dryRun,
            verbose: globalOpts.verbose,
            body,
          },
        );
        printDone(globalOpts.format, `${ruleIds.length} rules reordered.`);
      } catch (error) {
        printError(error);
        await exit(1);
      }
    });

  // ── toggle ──
  rules
    .command('toggle')
    .description('Enable or disable a rule')
    .requiredOption('--group-id <groupId>', 'Policy group ID')
    .requiredOption('--version-id <versionId>', 'Policy version ID')
    .requiredOption('--id <ruleId>', 'Rule ID')
    .requiredOption('--enabled <boolean>', 'true or false')
    .addHelpText(
      'after',
      dedent`

        Disabled rules are skipped during execution without deleting them.

        Example:
          $ lexq rules toggle --group-id <gid> --version-id <vid> --id <rid> --enabled false
      `,
    )
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();
        // A value other than true or false would go out as false, so `--enabled TRUE` would
        // disable the rule.
        if (opts.enabled !== 'true' && opts.enabled !== 'false') {
          throw new Error(`--enabled takes true or false, not ${JSON.stringify(opts.enabled)}.`);
        }
        const isEnabled = opts.enabled === 'true';

        await apiRequest<void>(
          'PATCH',
          apiPath`policy-groups/${opts.groupId}/versions/${opts.versionId}/rules/${opts.id}/enabled`,
          {
            apiKey: globalOpts.apiKey,
            baseUrl: globalOpts.baseUrl,
            dryRun: globalOpts.dryRun,
            verbose: globalOpts.verbose,
            body: { isEnabled },
          },
        );
        printDone(globalOpts.format, `Rule ${opts.id} ${isEnabled ? 'enabled' : 'disabled'}.`);
      } catch (error) {
        printError(error);
        await exit(1);
      }
    });
}
