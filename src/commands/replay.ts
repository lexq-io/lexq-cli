import { REPLAY_WINDOW_MAX_RECORDS } from '@/types/constants';
import { DRY_RUN_LIMIT_NOTE } from '@/lib/dry-run-limit';
import { SINGLE_REPLAY_FAILED_NOTE, WINDOW_REPLAY_FAILED_NOTE } from '@/lib/failed-executions';
import { type Command } from 'commander';
import dedent from 'dedent';
import { apiRequest } from '@/lib/api-client';
import { EXPORT_FORMATS, fileFormat, runExport } from '@/lib/export';
import type { PageResponse } from '@/types/api';
import { exit } from '@/lib/exit';
import { printDone, printJson, printTable, printError, type OutputFormat } from '@/lib/output';
import { confirm } from '@/lib/prompt';
import type {
  DecisionReplayResponse,
  ReplayJobListItem,
  ReplayJobSubmitResponse,
} from '@/types/replay';
import { WINDOW_END_DAY, WINDOW_START_DAY, utcMinute } from '@/lib/dates';
import { apiPath } from '@/lib/api-path';
import { wholeNumber } from '@/lib/whole-number';

export function registerReplayCommands(program: Command): void {
  const replay = program
    .command('replay')
    .description('Decision Replay')
    .addHelpText(
      'after',
      dedent`

        Re-evaluate past production executions against a candidate version.

        Commands:
          decision  Replay one execution and show the decision diff (sync, free)
          start     Submit a window replay job — blast radius (async, billed)
          list      List replay job history
          get       Poll a job's status, summary, and changed samples
          cancel    Cancel a PENDING/RUNNING job
          export    Export the result of a completed job

        A replay sends no webhook, notification, or event: rule actions produce no outward effects.
      `,
    );

  // ── decision ──
  replay
    .command('decision')
    .description('Replay a single execution against a candidate version')
    .requiredOption('--trace-id <traceId>', 'Trace ID of the past execution')
    .requiredOption('--version-id <versionId>', 'Candidate version to re-evaluate against')
    .addHelpText(
      'after',
      dedent`

        Returns decisionChanged, effect changes, fired rules on both sides,
        and a determinism verdict.

        ${SINGLE_REPLAY_FAILED_NOTE}

        ${DRY_RUN_LIMIT_NOTE}

        Example:
          $ lexq replay decision --trace-id <tid> --version-id <vid>
      `,
    )
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();
        const data = await apiRequest<DecisionReplayResponse>('POST', 'replay/decisions', {
          apiKey: globalOpts.apiKey,
          baseUrl: globalOpts.baseUrl,
          dryRun: globalOpts.dryRun,
          verbose: globalOpts.verbose,
          body: { traceId: opts.traceId, candidateVersionId: opts.versionId },
        });
        printJson(data);
      } catch (error) {
        printError(error);
        await exit(1);
      }
    });

  // ── start ──
  replay
    .command('start')
    .description('Submit a window replay job (blast radius)')
    .requiredOption('--version-id <versionId>', 'Candidate version to re-evaluate against')
    .requiredOption('--from <date>', WINDOW_START_DAY)
    .requiredOption('--to <date>', WINDOW_END_DAY)
    .option('--max-records <number>', `Sample cap (hard cap ${REPLAY_WINDOW_MAX_RECORDS / 1000}k)`)
    .addHelpText(
      'after',
      dedent`

        Billed per replayed record (REPLAY metric). Poll with "lexq replay get".

        Example:
          $ lexq replay start --version-id <vid> --from 2026-06-01 --to 2026-06-30
      `,
    )
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();
        const body: Record<string, unknown> = {
          candidateVersionId: opts.versionId,
          from: opts.from,
          to: opts.to,
        };
        if (opts.maxRecords !== undefined) {
          body.maxRecords = wholeNumber('--max-records', opts.maxRecords);
        }

        const data = await apiRequest<ReplayJobSubmitResponse>('POST', 'replay/jobs', {
          apiKey: globalOpts.apiKey,
          baseUrl: globalOpts.baseUrl,
          dryRun: globalOpts.dryRun,
          verbose: globalOpts.verbose,
          body,
        });
        printJson(data);
      } catch (error) {
        printError(error);
        await exit(1);
      }
    });

  // ── list ──
  replay
    .command('list')
    .description('List replay jobs')
    .option('--page <number>', 'Page number', '0')
    .option('--size <number>', 'Page size', '20')
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();
        const format: OutputFormat = globalOpts.format ?? 'json';

        const data = await apiRequest<PageResponse<ReplayJobListItem>>('GET', 'replay/jobs', {
          apiKey: globalOpts.apiKey,
          baseUrl: globalOpts.baseUrl,
          dryRun: globalOpts.dryRun,
          verbose: globalOpts.verbose,
          params: { page: opts.page, size: opts.size },
        });

        if (format === 'table') {
          printTable(
            ['Job', 'Version', 'Window (org time zone)', 'Status', 'Progress', 'Changed', 'At'],
            data.content.map((j) => [
              j.jobId.substring(0, 12),
              j.candidateVersionName ?? '–',
              `${j.fromDate}~${j.toDate}`,
              j.status,
              `${j.progress}%`,
              `${j.changedCount}${j.capped ? ' (capped)' : ''}`,
              utcMinute(j.createdAt),
            ]),
            { truncate: 24 },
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

  // ── get ──
  replay
    .command('get')
    .description('Get replay job status and results')
    .requiredOption('--id <jobId>', 'Replay job ID')
    .addHelpText(
      'after',
      dedent`

        ${WINDOW_REPLAY_FAILED_NOTE}
      `,
    )
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();
        const data = await apiRequest('GET', apiPath`replay/jobs/${opts.id}`, {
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

  // ── cancel ──
  replay
    .command('cancel')
    .description('Cancel a PENDING/RUNNING replay job')
    .requiredOption('--id <jobId>', 'Replay job ID')
    .option('--force', 'Skip confirmation prompt')
    .addHelpText(
      'after',
      dedent`

        Use --force to skip the confirmation prompt.
      `,
    )
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();

        await confirm(`Cancel replay job ${opts.id}?`, opts.force || globalOpts.dryRun);

        await apiRequest<void>('POST', apiPath`replay/jobs/${opts.id}/cancel`, {
          apiKey: globalOpts.apiKey,
          baseUrl: globalOpts.baseUrl,
          dryRun: globalOpts.dryRun,
          verbose: globalOpts.verbose,
        });
        printDone(globalOpts.format, `Replay job ${opts.id} canceled.`);
      } catch (error) {
        printError(error);
        await exit(1);
      }
    });

  // ── export ──
  replay
    .command('export')
    .description('Export the result of a completed replay job')
    .requiredOption('--id <jobId>', 'Replay job ID')
    .option('--as <fmt>', `Exported file format: ${EXPORT_FORMATS.join(' or ')}`, 'json')
    .option('--output <path>', 'Output file path')
    .addHelpText(
      'after',
      dedent`

        Only COMPLETED jobs can be exported.

        Both formats carry the execution counts, the effect blast radius and the changed
        samples, the last two with each action's parameters. In CSV, each of the three is
        a separate section with fixed columns. JSON keeps the parameters as an object,
        including any that have no CSV column.

        The file can list more changed samples than "lexq replay get" shows.
        changedCount is how many decisions changed, and exportedChangedCount is how
        many of those the file lists, which can be fewer.

        Examples:
          $ lexq replay export --id <jobId> --as csv --output blast-radius.csv
          $ lexq replay export --id <jobId> --as json
      `,
    )
    .action(async (opts, command) => {
      try {
        const globalOpts = program.opts();

        await runExport(apiPath`replay/jobs/${opts.id}/export`, fileFormat(command), {
          apiKey: globalOpts.apiKey,
          baseUrl: globalOpts.baseUrl,
          dryRun: globalOpts.dryRun,
          verbose: globalOpts.verbose,
          output: opts.output,
          printFormat: globalOpts.format,
        });
      } catch (error) {
        printError(error);
        await exit(1);
      }
    });
}
