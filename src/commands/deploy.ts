import { type Command } from 'commander';
import dedent from 'dedent';
import { apiRequest } from '@/lib/api-client';
import type { PageResponse, UnregisteredFact } from '@/types/api';
import { exit } from '@/lib/exit';
import {
  groupLabel,
  printDone,
  printJson,
  printTable,
  printError,
  printUnregisteredFactsWarning,
  type OutputFormat,
} from '@/lib/output';
import type {
  DeployGateStatus,
  DeploymentSummary,
  DeploymentDetail,
  DeploymentStatus,
  DeploymentSchedule,
  PublishRequest,
  DeployRequest,
  RollbackRequest,
  UndeployRequest,
  ScheduleRequest,
} from '@/types/deploy';
import { DeploymentType } from '@/types/enums';
import { SCHEDULE_TICK_MAX_MILLIS } from '@/types/constants';
import { END_DAY, START_DAY, utcMinute } from '@/lib/dates';
import {
  GATE_CONSOLE_NOTE,
  GATE_COUNTING_NOTE,
  GATE_FIELD_NOTES,
  GATE_NOTE,
  GATE_REJECTION_NOTE,
  GATE_SCHEDULE_NOTE,
} from '@/lib/deploy-gate';
import { apiPath } from '@/lib/api-path';
import { confirm } from '@/lib/prompt';
import { safeLine } from '@/lib/safe-json';

export function registerDeployCommands(program: Command): void {
  const deploy = program
    .command('deploy')
    .description('Deployment lifecycle and history')
    .addHelpText(
      'after',
      dedent`

        Lifecycle: Publish (DRAFT→ACTIVE) → Deploy or Schedule (ACTIVE→LIVE) → Rollback / Undeploy

        Commands:
          publish     Lock a DRAFT version (DRAFT → ACTIVE)
          live        Push an ACTIVE version to production traffic
          rollback    Revert to the previous deployed version
          undeploy    Remove the live version (stops all traffic)
          schedule    Schedule an ACTIVE version to auto-deploy at its effective start
          unschedule  Cancel the pending scheduled deployment
          schedules   List scheduled deployments (all statuses)
          history     List deployment history with filters
          detail      Get deployment detail with integrity check
          overview    Show all groups' deployment status at a glance
          deployable  List ACTIVE versions available for deployment
          gate        Show what a version still needs to pass the deploy gate
          diff        Compare rule snapshots between two versions

        Always dry-run and verify before publishing. Cannot deploy a DRAFT — publish first.
      `,
    );

  // ── publish ──
  deploy
    .command('publish')
    .description('Publish a DRAFT version (DRAFT → ACTIVE)')
    .requiredOption('--group-id <groupId>', 'Policy group ID')
    .requiredOption('--version-id <versionId>', 'Version ID to publish')
    .requiredOption('--memo <memo>', 'Publish Deployment memo')
    .addHelpText(
      'after',
      dedent`

        Locks the version permanently. Rules cannot be modified after publishing.
        A snapshot hash is generated for integrity verification.
        A version whose effective end has already passed cannot be published (P-058).

        Example:
          $ lexq deploy publish --group-id <gid> --version-id <vid> --memo "Validated via dry-run"
      `,
    )
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();
        await warnUnregisteredFacts(globalOpts, opts.groupId, opts.versionId);
        await apiRequest<void>(
          'POST',
          apiPath`policy-groups/${opts.groupId}/versions/${opts.versionId}/publish`,
          {
            apiKey: globalOpts.apiKey,
            baseUrl: globalOpts.baseUrl,
            dryRun: globalOpts.dryRun,
            verbose: globalOpts.verbose,
            body: { memo: opts.memo } satisfies PublishRequest,
          },
        );
        printDone(globalOpts.format, `Version ${opts.versionId} published.`);
      } catch (error) {
        printError(error);
        await exit(1);
      }
    });

  // ── live ──
  deploy
    .command('live')
    .description('Deploy an ACTIVE version to live traffic')
    .requiredOption('--group-id <groupId>', 'Policy group ID')
    .requiredOption('--version-id <versionId>', 'Version ID to deploy')
    .requiredOption('--memo <memo>', 'Live Deployment memo')
    .addHelpText(
      'after',
      dedent`

        Takes effect immediately. The version starts receiving production traffic.
        A version whose effective start has not arrived (P-037) or whose effective end
        has passed (P-058) is rejected.

        ${GATE_REJECTION_NOTE} "lexq deploy gate" shows what is missing.

        Example:
          $ lexq deploy live --group-id <gid> --version-id <vid> --memo "Go live — v3"
      `,
    )
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();
        await warnUnregisteredFacts(globalOpts, opts.groupId, opts.versionId);
        await apiRequest<void>('POST', apiPath`policy-groups/${opts.groupId}/deploy`, {
          apiKey: globalOpts.apiKey,
          baseUrl: globalOpts.baseUrl,
          dryRun: globalOpts.dryRun,
          verbose: globalOpts.verbose,
          body: { versionId: opts.versionId, memo: opts.memo } satisfies DeployRequest,
        });
        printDone(globalOpts.format, `Version ${opts.versionId} deployed to live.`);
      } catch (error) {
        printError(error);
        await exit(1);
      }
    });

  // ── rollback ──
  deploy
    .command('rollback')
    .description('Rollback to the previous deployed version')
    .requiredOption('--group-id <groupId>', 'Policy group ID')
    .requiredOption('--memo <memo>', 'Rollback reason')
    .option(
      '--expected-current-version-id <versionId>',
      'currentVersionId from your last read of the group',
    )
    .option(
      '--expected-current-deployment-id <deploymentId>',
      'currentDeploymentId from your last read of the group',
    )
    .option('--force', 'Skip confirmation prompt')
    .addHelpText(
      'after',
      dedent`

        Reverts to the version that was live before the current one.
        Only available if the previous version is still ACTIVE and its effective end
        has not passed (P-058).

        Run lexq groups get first: currentVersionName is live now and
        previousVersionName is what a rollback restores. Pass the group's
        currentVersionId and currentDeploymentId with the two --expected-* options.
        The server checks only the values you pass. If anyone deployed, rolled back
        or undeployed in between, the rollback is rejected with 409 and nothing
        changes: P-062 if another version or no version is live, P-063 if the same
        version is live but from a newer deployment. Read the group again before
        retrying.

        Example:
          $ lexq groups get --id <gid>
          $ lexq deploy rollback --group-id <gid> --memo "High error rate" \
              --expected-current-version-id <currentVersionId> \
              --expected-current-deployment-id <currentDeploymentId> --force
      `,
    )
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();

        await confirm(`Rollback group ${opts.groupId}?`, opts.force || globalOpts.dryRun);

        await apiRequest<void>('POST', apiPath`policy-groups/${opts.groupId}/rollback`, {
          apiKey: globalOpts.apiKey,
          baseUrl: globalOpts.baseUrl,
          dryRun: globalOpts.dryRun,
          verbose: globalOpts.verbose,
          body: {
            memo: opts.memo,
            expectedCurrentVersionId: opts.expectedCurrentVersionId,
            expectedCurrentDeploymentId: opts.expectedCurrentDeploymentId,
          } satisfies RollbackRequest,
        });
        printDone(globalOpts.format, `Group ${opts.groupId} rolled back.`);
      } catch (error) {
        printError(error);
        await exit(1);
      }
    });

  // ── undeploy ──
  deploy
    .command('undeploy')
    .description('Remove the live version from a group')
    .requiredOption('--group-id <groupId>', 'Policy group ID')
    .requiredOption('--memo <memo>', 'Undeploy reason')
    .option('--force', 'Skip confirmation prompt')
    .addHelpText(
      'after',
      dedent`

        Stops all traffic processing for this group until a new version is deployed.

        Example:
          $ lexq deploy undeploy --group-id <gid> --memo "Maintenance window" --force
      `,
    )
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();

        await confirm(`Undeploy group ${opts.groupId}?`, opts.force || globalOpts.dryRun);

        await apiRequest<void>('POST', apiPath`policy-groups/${opts.groupId}/undeploy`, {
          apiKey: globalOpts.apiKey,
          baseUrl: globalOpts.baseUrl,
          dryRun: globalOpts.dryRun,
          verbose: globalOpts.verbose,
          body: { memo: opts.memo } satisfies UndeployRequest,
        });
        printDone(globalOpts.format, `Group ${opts.groupId} undeployed.`);
      } catch (error) {
        printError(error);
        await exit(1);
      }
    });

  // ── history ──
  deploy
    .command('history')
    .description('List deployment history')
    .option('--group-id <groupId>', 'Filter by policy group')
    .option('--types <types>', `Filter by types (comma-separated: ${DeploymentType.join(',')})`)
    .option('--start-date <date>', START_DAY)
    .option('--end-date <date>', END_DAY)
    .option('--page <number>', 'Page number', '0')
    .option('--size <number>', 'Page size', '20')
    .addHelpText(
      'after',
      dedent`

        Example:
          $ lexq deploy history --group-id <gid> --types DEPLOY,ROLLBACK --format table
      `,
    )
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();
        const format: OutputFormat = globalOpts.format ?? 'json';

        const params: Record<string, string> = { page: opts.page, size: opts.size };
        if (opts.groupId) params.groupId = opts.groupId;
        if (opts.types) params.types = opts.types;
        if (opts.startDate) params.startDate = opts.startDate;
        if (opts.endDate) params.endDate = opts.endDate;

        const data = await apiRequest<PageResponse<DeploymentSummary>>('GET', 'deployments', {
          apiKey: globalOpts.apiKey,
          baseUrl: globalOpts.baseUrl,
          dryRun: globalOpts.dryRun,
          verbose: globalOpts.verbose,
          params,
        });

        if (format === 'table') {
          printTable(
            ['ID', 'Type', 'Group', 'Version', 'By', 'At'],
            data.content.map((d) => [
              d.id.substring(0, 8),
              d.deploymentType,
              groupLabel(d.policyGroupName, d.policyGroupArchivedAt),
              d.versionNo != null ? `v${d.versionNo}` : '–',
              d.deployedByName,
              utcMinute(d.deployedAt),
            ]),
            { truncate: 20 },
          );
          console.log(`\n${data.totalElements} total · page ${data.pageNo + 1}/${data.totalPages}`);
        } else {
          printJson(data);
        }
      } catch (error) {
        printError(error);
        await exit(1);
      }
    });

  // ── detail ──
  deploy
    .command('detail')
    .description('Get deployment detail')
    .requiredOption('--id <deploymentId>', 'Deployment ID')
    .addHelpText(
      'after',
      dedent`

        Includes snapshot hash and integrity check (hashValid field).
      `,
    )
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();
        const data = await apiRequest<DeploymentDetail>('GET', apiPath`deployments/${opts.id}`, {
          apiKey: globalOpts.apiKey,
          baseUrl: globalOpts.baseUrl,
          dryRun: globalOpts.dryRun,
          verbose: globalOpts.verbose,
        });
        printJson(data);
      } catch (error) {
        printError(error);
        await exit(1);
      }
    });

  // ── overview ──
  deploy
    .command('overview')
    .description('Show deployment status overview for all groups')
    .addHelpText(
      'after',
      dedent`

        Shows which version is live for each group, who deployed it, and when.

        Example:
          $ lexq deploy overview --format table
      `,
    )
    .action(async () => {
      try {
        const globalOpts = program.opts();
        const format: OutputFormat = globalOpts.format ?? 'json';

        const data = await apiRequest<DeploymentStatus[]>('GET', 'deployments/overview', {
          apiKey: globalOpts.apiKey,
          baseUrl: globalOpts.baseUrl,
          dryRun: globalOpts.dryRun,
          verbose: globalOpts.verbose,
        });

        if (format === 'table') {
          printTable(
            ['Group', 'Name', 'Status', 'Current Version', 'Last Deploy'],
            data.map((d) => [
              d.groupId.substring(0, 8),
              d.groupName,
              d.groupStatus,
              d.currentVersionName ?? '–',
              utcMinute(d.lastDeployedAt),
            ]),
          );
        } else {
          printJson(data);
        }
      } catch (error) {
        printError(error);
        await exit(1);
      }
    });

  // ── deployable ──
  deploy
    .command('deployable')
    .description('List deployable (ACTIVE) versions for a group')
    .requiredOption('--group-id <groupId>', 'Policy group ID')
    .addHelpText(
      'after',
      dedent`

        Shows the ACTIVE versions of the group. Only published versions appear here. A version that
        the deploy gate would reject is listed too: check it with "lexq deploy gate".
      `,
    )
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();
        const data = await apiRequest<unknown[]>(
          'GET',
          apiPath`deployments/groups/${opts.groupId}/deployable-versions`,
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

  // ── gate ──
  deploy
    .command('gate')
    .description('Show what a version still needs to pass the deploy gate')
    .requiredOption('--group-id <groupId>', 'Policy group ID')
    .requiredOption('--version-id <versionId>', 'Policy version ID')
    .addHelpText(
      'after',
      dedent`

        ${GATE_NOTE}

        - enabled: ${GATE_FIELD_NOTES.enabled}
        - snapshotHash: ${GATE_FIELD_NOTES.snapshotHash}
        - missing: ${GATE_FIELD_NOTES.missing}
        - unresolvedVerificationId: ${GATE_FIELD_NOTES.unresolvedVerificationId}

        ${GATE_COUNTING_NOTE}

        ${GATE_CONSOLE_NOTE}

        Example:
          $ lexq deploy gate --group-id <gid> --version-id <vid>
      `,
    )
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();
        const data = await apiRequest<DeployGateStatus>(
          'GET',
          apiPath`policy-groups/${opts.groupId}/versions/${opts.versionId}/deploy-gate`,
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

  // ── diff ──
  deploy
    .command('diff')
    .description('Compare snapshot diff between two versions')
    .requiredOption('--base <versionId>', 'Base version ID')
    .requiredOption('--target <versionId>', 'Target version ID')
    .addHelpText(
      'after',
      dedent`

        Shows added, removed, and modified rules between two versions.

        Example:
          $ lexq deploy diff --base <v1-id> --target <v2-id>
      `,
    )
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();
        const data = await apiRequest<unknown>('GET', 'deployments/diff', {
          apiKey: globalOpts.apiKey,
          baseUrl: globalOpts.baseUrl,
          dryRun: globalOpts.dryRun,
          verbose: globalOpts.verbose,
          params: { baseVersionId: opts.base, targetVersionId: opts.target },
        });
        printJson(data);
      } catch (error) {
        printError(error);
        await exit(1);
      }
    });

  // ── schedule ──
  deploy
    .command('schedule')
    .description('Schedule an ACTIVE version to auto-deploy at its effective start')
    .requiredOption('--group-id <groupId>', 'Policy group ID')
    .requiredOption('--version-id <versionId>', 'Version ID to schedule')
    .requiredOption('--memo <memo>', 'Schedule memo')
    .addHelpText(
      'after',
      dedent`

        The version must be ACTIVE with a future effective start date; it is
        deployed automatically within ${SCHEDULE_TICK_MAX_MILLIS / 1000} seconds after that time.
        That time is the version's effectiveFrom, set on the DRAFT before publishing;
        this command takes no time of its own.
        One pending schedule per group. Manual deploy/rollback/undeploy, starting
        an A/B test, or archiving the group cancels the pending schedule.

        ${GATE_REJECTION_NOTE} "lexq deploy gate" shows what is missing. ${GATE_SCHEDULE_NOTE}

        Example:
          $ lexq deploy schedule --group-id <gid> --version-id <vid> --memo "Q4 pricing"
      `,
    )
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();
        const data = await apiRequest<DeploymentSchedule>(
          'POST',
          apiPath`policy-groups/${opts.groupId}/schedule`,
          {
            apiKey: globalOpts.apiKey,
            baseUrl: globalOpts.baseUrl,
            dryRun: globalOpts.dryRun,
            verbose: globalOpts.verbose,
            body: { versionId: opts.versionId, memo: opts.memo } satisfies ScheduleRequest,
          },
        );
        if (globalOpts.format === 'table') {
          console.log(`✓ Scheduled v${data.versionNo ?? '?'} for ${data.scheduledFor}.`);
        } else {
          printJson(data);
        }
      } catch (error) {
        printError(error);
        await exit(1);
      }
    });

  // ── unschedule ──
  deploy
    .command('unschedule')
    .description('Cancel the pending scheduled deployment for a group')
    .requiredOption('--group-id <groupId>', 'Policy group ID')
    .option('--force', 'Skip confirmation prompt')
    .addHelpText(
      'after',
      dedent`

        Cancels the PENDING schedule only — the version itself is not affected.

        Example:
          $ lexq deploy unschedule --group-id <gid> --force
      `,
    )
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();

        await confirm(
          `Cancel the pending scheduled deployment for group ${opts.groupId}?`,
          opts.force || globalOpts.dryRun,
        );

        await apiRequest<void>('DELETE', apiPath`policy-groups/${opts.groupId}/schedule`, {
          apiKey: globalOpts.apiKey,
          baseUrl: globalOpts.baseUrl,
          dryRun: globalOpts.dryRun,
          verbose: globalOpts.verbose,
        });
        printDone(globalOpts.format, `Scheduled deployment canceled for group ${opts.groupId}.`);
      } catch (error) {
        printError(error);
        await exit(1);
      }
    });

  // ── schedules ──
  deploy
    .command('schedules')
    .description('List scheduled deployments (all statuses, newest first)')
    .option('--page <number>', 'Page number', '0')
    .option('--size <number>', 'Page size', '20')
    .addHelpText(
      'after',
      dedent`

        For each schedule that failed, the table view also prints why, below the table. In JSON, the
        same text is in failureDetail. LexQ does not retry a failed schedule.

        Example:
          $ lexq deploy schedules --format table
      `,
    )
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();
        const format: OutputFormat = globalOpts.format ?? 'json';

        const data = await apiRequest<PageResponse<DeploymentSchedule>>(
          'GET',
          'policy-groups/schedules',
          {
            apiKey: globalOpts.apiKey,
            baseUrl: globalOpts.baseUrl,
            dryRun: globalOpts.dryRun,
            verbose: globalOpts.verbose,
            params: { page: opts.page, size: opts.size },
          },
        );

        if (format === 'table') {
          const groupOf = (s: DeploymentSchedule) =>
            groupLabel(s.policyGroupName, s.policyGroupArchivedAt, s.policyGroupId.substring(0, 8));
          const versionOf = (s: DeploymentSchedule) =>
            s.versionNo != null ? `v${s.versionNo}` : '–';
          printTable(
            ['Status', 'Group', 'Version', 'Scheduled For', 'By', 'Result'],
            data.content.map((s) => [
              s.status,
              groupOf(s),
              versionOf(s),
              utcMinute(s.scheduledFor),
              s.scheduledByName,
              s.status === 'EXECUTED'
                ? utcMinute(s.executedAt)
                : s.status === 'CANCELED'
                  ? (s.canceledReason ?? '–')
                  : s.status === 'FAILED'
                    ? (s.failedReason ?? '–')
                    : '–',
            ]),
            { truncate: 20 },
          );
          console.log(`\n${data.totalElements} total · page ${data.pageNo + 1}/${data.totalPages}`);

          // A reason is one or more sentences, too long for a cell.
          const failed = data.content.filter((s) => s.failureDetail);
          if (failed.length > 0) console.log(`\n── Failed Schedules ──`);
          for (const s of failed) {
            console.log(safeLine(`${groupOf(s)} ${versionOf(s)}: ${s.failureDetail}`));
          }
        } else {
          printJson(data);
        }
      } catch (error) {
        printError(error);
        await exit(1);
      }
    });
}

/**
 * Warn about unregistered facts before publish/live. Advisory and non-blocking.
 * Skipped under --dry-run, which must not reach the network.
 */
async function warnUnregisteredFacts(
  globalOpts: { apiKey?: string; baseUrl?: string; dryRun?: boolean; verbose?: boolean },
  groupId: string,
  versionId: string,
): Promise<void> {
  if (globalOpts.dryRun) return;
  try {
    const facts = await apiRequest<UnregisteredFact[]>(
      'GET',
      apiPath`policy-groups/${groupId}/versions/${versionId}/unregistered-facts`,
      { apiKey: globalOpts.apiKey, baseUrl: globalOpts.baseUrl, verbose: globalOpts.verbose },
    );
    printUnregisteredFactsWarning(facts);
  } catch {
    // A failed advisory warning never blocks the deployment.
  }
}
