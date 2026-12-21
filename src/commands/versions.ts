import { type Command } from 'commander';
import dedent from 'dedent';
import { apiRequest } from '@/lib/api-client';
import { parseJson } from '@/lib/lossless-json';
import type { PageResponse } from '@/types/api';
import { printJson, printTable, printError, type OutputFormat } from '@/lib/output';
import type { PolicyVersionSummary } from '@/types/versions';
import { COMMIT_MESSAGE_MAX_LENGTH } from '@/types/constants';
import { INSTANT, utcMinute } from '@/lib/dates';
import { apiPath } from '@/lib/api-path';

export function registerVersionCommands(program: Command): void {
  const versions = program
    .command('versions')
    .description('Manage policy versions')
    .addHelpText(
      'after',
      dedent`

        A version is an immutable snapshot of rules within a policy group.

        Lifecycle: DRAFT → ACTIVE (publish) → EXPIRED (past effectiveTo)
        A version stays ACTIVE after a newer version goes live, so you can roll back to it.
        Deleting a DRAFT removes it. Deleting a published version (ACTIVE or EXPIRED)
        keeps it as ARCHIVED instead, hidden from 'lexq versions list'. It can no longer
        be deployed, executed, tested, or cloned.

        Commands:
          list      List versions for a group
          get       Get version detail
          create    Create a new DRAFT version
          update    Update DRAFT version metadata
          delete    Delete a DRAFT, ACTIVE, or EXPIRED version
          clone     Duplicate a version (creates a new DRAFT with same rules)

        Only DRAFT versions can be modified. Published versions are locked.
      `,
    );

  // ── list ──
  versions
    .command('list')
    .description('List versions for a policy group')
    .requiredOption('--group-id <groupId>', 'Policy group ID')
    .option('--page <number>', 'Page number', '0')
    .option('--size <number>', 'Page size', '20')
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();
        const format: OutputFormat = globalOpts.format ?? 'json';

        const data = await apiRequest<PageResponse<PolicyVersionSummary>>(
          'GET',
          apiPath`policy-groups/${opts.groupId}/versions`,
          {
            apiKey: globalOpts.apiKey,
            baseUrl: globalOpts.baseUrl,
            dryRun: globalOpts.dryRun,
            verbose: globalOpts.verbose,
            params: { page: opts.page, size: opts.size },
          },
        );

        if (format === 'table') {
          printTable(
            ['ID', 'v#', 'Status', 'Commit', 'Hash', 'Created'],
            data.content.map((v) => [
              v.id,
              `v${v.versionNo}`,
              v.status,
              v.commitMessage ?? '–',
              v.snapshotHash ? v.snapshotHash.substring(0, 8) : '–',
              utcMinute(v.createdAt),
            ]),
            { truncate: 24 },
          );
          console.log(`\n${data.totalElements} total · page ${data.pageNo + 1}/${data.totalPages}`);
        } else {
          printJson(data);
        }
      } catch (error) {
        printError(error);
        process.exit(1);
      }
    });

  // ── get ──
  versions
    .command('get')
    .description('Get a policy version by ID')
    .requiredOption('--group-id <groupId>', 'Policy group ID')
    .requiredOption('--id <versionId>', 'Policy version ID')
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();
        const data = await apiRequest<PolicyVersionSummary>(
          'GET',
          apiPath`policy-groups/${opts.groupId}/versions/${opts.id}`,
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
        process.exit(1);
      }
    });

  // ── create ──
  versions
    .command('create')
    .description('Create a new draft version')
    .requiredOption('--group-id <groupId>', 'Policy group ID')
    .option('--commit-message <message>', 'Commit message')
    .option('--effective-from <instant>', `Effective start, ${INSTANT}`)
    .option('--effective-to <instant>', `Effective end, ${INSTANT}`)
    .option('--json <body>', 'Full request body as JSON (overrides other options)')
    .addHelpText(
      'after',
      dedent`

        Examples:
          $ lexq versions create --group-id <gid> --commit-message "Initial version"

          $ lexq versions create --group-id <gid> --json '{
              "commitMessage": "Seasonal promo",
              "effectiveFrom": "2026-06-01T00:00:00Z",
              "effectiveTo": "2026-08-31T23:59:59Z"
            }'

        Fields:
          commitMessage    string      Version description (optional, max ${COMMIT_MESSAGE_MAX_LENGTH} chars)
          effectiveFrom    instant     Start of effective period (optional, with Z or an offset)
          effectiveTo      instant     End of effective period (optional, auto-expires)
      `,
    )
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();
        const body = opts.json ? parseJson(opts.json) : buildCreateBody(opts);

        const data = await apiRequest<PolicyVersionSummary>(
          'POST',
          apiPath`policy-groups/${opts.groupId}/versions`,
          {
            apiKey: globalOpts.apiKey,
            baseUrl: globalOpts.baseUrl,
            dryRun: globalOpts.dryRun,
            verbose: globalOpts.verbose,
            body,
          },
        );
        printJson(data);
      } catch (error) {
        printError(error);
        process.exit(1);
      }
    });

  // ── update ──
  versions
    .command('update')
    .description('Update a draft version metadata')
    .requiredOption('--group-id <groupId>', 'Policy group ID')
    .requiredOption('--id <versionId>', 'Policy version ID')
    .option('--commit-message <message>', 'Commit message')
    .option('--effective-from <instant>', `Effective start, ${INSTANT}`)
    .option('--effective-to <instant>', `Effective end, ${INSTANT}`)
    .option('--clear-effective-from', 'Remove the effective start')
    .option('--clear-effective-to', 'Remove the effective end')
    .option('--json <body>', 'Full request body as JSON (overrides other options)')
    .addHelpText(
      'after',
      dedent`

        Only DRAFT versions can be updated. Published (ACTIVE) versions are immutable.

        Omitted options keep their current values. To remove an end of the effective
        window, pass --clear-effective-from or --clear-effective-to instead of a value.

        Examples:
          $ lexq versions update --group-id <gid> --id <vid> --commit-message "Updated rules"
          $ lexq versions update --group-id <gid> --id <vid> --clear-effective-to
      `,
    )
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();
        const body = opts.json ? parseJson(opts.json) : buildUpdateBody(opts);

        const data = await apiRequest<PolicyVersionSummary>(
          'PUT',
          apiPath`policy-groups/${opts.groupId}/versions/${opts.id}`,
          {
            apiKey: globalOpts.apiKey,
            baseUrl: globalOpts.baseUrl,
            dryRun: globalOpts.dryRun,
            verbose: globalOpts.verbose,
            body,
          },
        );
        printJson(data);
      } catch (error) {
        printError(error);
        process.exit(1);
      }
    });

  // ── delete ──
  versions
    .command('delete')
    .description('Delete a policy version')
    .requiredOption('--group-id <groupId>', 'Policy group ID')
    .requiredOption('--id <versionId>', 'Policy version ID')
    .option('--force', 'Skip confirmation prompt')
    .addHelpText(
      'after',
      dedent`

        DRAFT, ACTIVE, and EXPIRED versions can be deleted. A version that is live,
        in an A/B test (P-017), or targeted by a pending scheduled deployment (P-043)
        cannot be deleted. Deleting a DRAFT removes it. Deleting a published (ACTIVE or
        EXPIRED) version keeps it as ARCHIVED instead. Use --force to skip confirmation.
      `,
    )
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();

        if (!opts.force) {
          const { createInterface } = await import('node:readline/promises');
          const rl = createInterface({ input: process.stdin, output: process.stdout });
          const answer = await rl.question(`Delete version ${opts.id}? [y/N] `);
          rl.close();
          if (answer.toLowerCase() !== 'y') {
            console.log('Canceled.');
            return;
          }
        }

        await apiRequest<void>(
          'DELETE',
          apiPath`policy-groups/${opts.groupId}/versions/${opts.id}`,
          {
            apiKey: globalOpts.apiKey,
            baseUrl: globalOpts.baseUrl,
            dryRun: globalOpts.dryRun,
            verbose: globalOpts.verbose,
          },
        );
        console.log(`✓ Version ${opts.id} deleted.`);
      } catch (error) {
        printError(error);
        process.exit(1);
      }
    });

  // ── clone ──
  versions
    .command('clone')
    .description('Clone (duplicate) a policy version')
    .requiredOption('--group-id <groupId>', 'Policy group ID')
    .requiredOption('--id <versionId>', 'Source version ID to clone')
    .addHelpText(
      'after',
      dedent`

        Creates a new DRAFT version with all rules copied from the source.
        Use this to iterate on a published version without modifying it.

        Example:
          $ lexq versions clone --group-id <gid> --id <source-vid>
      `,
    )
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();
        const data = await apiRequest<PolicyVersionSummary>(
          'POST',
          apiPath`policy-groups/${opts.groupId}/versions/${opts.id}/clone`,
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
        process.exit(1);
      }
    });
}

// ── Helpers ──

function buildCreateBody(opts: Record<string, string | undefined>): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (opts.commitMessage) body.commitMessage = opts.commitMessage;
  if (opts.effectiveFrom) body.effectiveFrom = opts.effectiveFrom;
  if (opts.effectiveTo) body.effectiveTo = opts.effectiveTo;
  return body;
}

function buildUpdateBody(
  opts: Record<string, string | boolean | undefined>,
): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (opts.commitMessage) body.commitMessage = opts.commitMessage;
  if (opts.effectiveFrom) body.effectiveFrom = opts.effectiveFrom;
  if (opts.effectiveTo) body.effectiveTo = opts.effectiveTo;
  if (opts.clearEffectiveFrom) body.clearEffectiveFrom = true;
  if (opts.clearEffectiveTo) body.clearEffectiveTo = true;
  return body;
}
