import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { type Command } from 'commander';
import dedent from 'dedent';
import { apiRequest, readFileText, refusal } from '@/lib/api-client';
import { uploadDataset } from '@/lib/dataset-upload';
import { DRY_RUN_LIMIT_NOTE } from '@/lib/dry-run-limit';
import { EXPORT_FORMATS, fileFormat, runExport } from '@/lib/export';
import { formatCount } from '@/lib/format-count';
import { parseJson, type LosslessNumber } from '@/lib/lossless-json';
import type { PageResponse } from '@/types/api';
import { groupLabel, printJson, printTable, printError, type OutputFormat } from '@/lib/output';
import { safeFile, safeJson, safeLine } from '@/lib/safe-json';
import type {
  DryRunCompareResponse,
  DryRunResponse,
  RequirementsResponse,
  SimulationDetailResponse,
  SimulationHistoryResponse,
  SimulationStartResponse,
} from '@/types/analytics';
import { loadConfig } from '@/lib/config';
import { END_DAY, START_DAY, utcMinute } from '@/lib/dates';
import { SimulationDatasetSource, SimulationDatasetType, SimulationStatus } from '@/types/enums';
import { apiPath } from '@/lib/api-path';

export function registerAnalyticsCommands(program: Command): void {
  const analytics = program
    .command('analytics')
    .description('Dry run, simulation, and requirements')
    .addHelpText(
      'after',
      dedent`

        Test and validate rules before deploying to production.

        Commands:
          dry-run          Test a single input against a version
          dry-run-compare  Compare results between two versions
          requirements     Show required input facts for a version
          simulation       Batch test against historical data (start, status, list, cancel, export)
          dataset          Upload datasets and download templates

        Workflow: facts check → dry-run → publish → simulation → deploy
      `,
    );

  // ══════════════════════════════════════════════════
  // Dry Run
  // ══════════════════════════════════════════════════

  analytics
    .command('dry-run')
    .description('Execute a single dry run against a version')
    .requiredOption('--version-id <versionId>', 'Policy version ID')
    .option('--json <body>', 'Request body as JSON string')
    .option('--file <path>', 'Read request body from a JSON file')
    .option('--debug', 'Include debug traces', false)
    .addHelpText(
      'after',
      dedent`

        Examples:
          $ lexq analytics dry-run --version-id <vid> --debug \
              --json '{"facts": {"paymentAmount": 150000, "customerTier": "VIP"}}'

          $ lexq analytics dry-run --version-id <vid> --file test-input.json

        The request body must include a "facts" object. Use --debug for execution traces

        ${DRY_RUN_LIMIT_NOTE}
      `,
    )
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();
        const body = resolveBody(opts);

        if (!body.facts) {
          throw new Error('Request body must include "facts". Use --json or --file.');
        }

        body.includeDebugInfo = opts.debug;

        const data = await apiRequest<DryRunResponse>(
          'POST',
          apiPath`analytics/dry-run/versions/${opts.versionId}`,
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

  // ══════════════════════════════════════════════════
  // Dry Run Compare
  // ══════════════════════════════════════════════════

  analytics
    .command('dry-run-compare')
    .description('Compare dry run results between two versions')
    .option('--json <body>', 'Request body as JSON string')
    .option('--file <path>', 'Read request body from a JSON file')
    .addHelpText(
      'after',
      dedent`

        Example:
          $ lexq analytics dry-run-compare --json '{
              "versionIdA": "<version-a-id>",
              "versionIdB": "<version-b-id>",
              "facts": {"paymentAmount": 100000, "customerTier": "VIP"}
            }'

        Shows side-by-side which rules matched and what actions fired for each version.

        ${DRY_RUN_LIMIT_NOTE}
      `,
    )
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();
        const body = resolveBody(opts);

        if (!body.facts || !body.versionIdA || !body.versionIdB) {
          throw new Error(
            'Request body must include "facts", "versionIdA", "versionIdB". Use --json or --file.',
          );
        }

        const data = await apiRequest<DryRunCompareResponse>('POST', 'analytics/dry-run/compare', {
          apiKey: globalOpts.apiKey,
          baseUrl: globalOpts.baseUrl,
          dryRun: globalOpts.dryRun,
          verbose: globalOpts.verbose,
          body,
        });
        printJson(data);
      } catch (error) {
        printError(error);
        process.exit(1);
      }
    });

  // ══════════════════════════════════════════════════
  // Requirements
  // ══════════════════════════════════════════════════

  analytics
    .command('requirements')
    .description('Analyze required input facts for a version')
    .requiredOption('--group-id <groupId>', 'Policy group ID')
    .requiredOption('--version-id <versionId>', 'Policy version ID')
    .addHelpText(
      'after',
      dedent`

        Shows all facts referenced in conditions and actions, along with an example request body.

        Example:
          $ lexq analytics requirements --group-id <gid> --version-id <vid> --format table
      `,
    )
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();
        const format: OutputFormat = globalOpts.format ?? 'json';

        const data = await apiRequest<RequirementsResponse>(
          'GET',
          apiPath`analytics/groups/${opts.groupId}/versions/${opts.versionId}/requirements`,
          {
            apiKey: globalOpts.apiKey,
            baseUrl: globalOpts.baseUrl,
            dryRun: globalOpts.dryRun,
            verbose: globalOpts.verbose,
          },
        );

        if (format === 'table') {
          printTable(
            ['Key', 'Type', 'Name', 'Required', 'Used By'],
            data.requiredFacts.map((f) => [
              f.key,
              f.type ?? '–',
              f.displayName ?? '–',
              f.required ? '✓' : '–',
              f.usedBy.join(', ') || '–',
            ]),
          );
          console.log('\nExample request:');
          printJson(data.exampleRequest);
        } else {
          printJson(data);
        }
      } catch (error) {
        printError(error);
        process.exit(1);
      }
    });

  // ══════════════════════════════════════════════════
  // Simulation
  // ══════════════════════════════════════════════════

  const sim = analytics
    .command('simulation')
    .description('Manage batch simulations')
    .addHelpText(
      'after',
      dedent`

        Batch-test a version against historical data or uploaded datasets.

        Commands:
          start     Start a new simulation
          status    Check progress and results
          list      List simulation history
          cancel    Cancel a running simulation
          export    Export results as CSV or JSON

        Use --format table for summary view.
      `,
    );

  // ── start ──
  sim
    .command('start')
    .description('Start a new batch simulation')
    .option('--json <body>', 'Simulation request body as JSON')
    .option('--file <path>', 'Read request body from a JSON file')
    .addHelpText(
      'after',
      dedent`

        Example:
          $ lexq analytics simulation start --json '{
              "policyVersionId": "<vid>",
              "dataset": {
                "type": "HISTORICAL",
                "source": "EXECUTION_LOGS",
                "from": "2026-01-01",
                "to": "2026-01-31"
              },
              "options": {
                "baselinePolicyVersionId": "<baseline-vid>",
                "includeRuleStats": true,
                "maxRecords": 1000
              }
            }'

          $ lexq analytics simulation start --file simulation.json

        Dataset types: ${SimulationDatasetType.join(', ')}
        Dataset sources: ${SimulationDatasetSource.join(', ')}
        HISTORICAL from / to are yyyy-MM-dd, whole days in the organization time zone, both inclusive.
      `,
    )
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();
        if (!opts.json && !opts.file) {
          throw new Error('Request body is required. Use --json or --file.');
        }
        const body = resolveBody(opts);

        const data = await apiRequest<SimulationStartResponse>('POST', 'analytics/simulations', {
          apiKey: globalOpts.apiKey,
          baseUrl: globalOpts.baseUrl,
          dryRun: globalOpts.dryRun,
          verbose: globalOpts.verbose,
          body,
        });
        console.log(`✓ Simulation started: ${data.simulationId} (${data.status})`);
        printJson(data);
      } catch (error) {
        printError(error);
        process.exit(1);
      }
    });

  // ── status ──
  sim
    .command('status')
    .description('Get simulation status and results')
    .requiredOption('--id <simulationId>', 'Simulation ID')
    .addHelpText(
      'after',
      dedent`

        Shows progress, match rate, the metric comparison, and per-rule stats. When a
        baseline version was compared, also shows the change distribution, the policy
        impact, and the decision changes, if the result includes them.

        Example:
          $ lexq analytics simulation status --id <simId> --format table
      `,
    )
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();
        const format: OutputFormat = globalOpts.format ?? 'json';

        const data = await apiRequest<SimulationDetailResponse>(
          'GET',
          apiPath`analytics/simulations/${opts.id}`,
          {
            apiKey: globalOpts.apiKey,
            baseUrl: globalOpts.baseUrl,
            dryRun: globalOpts.dryRun,
            verbose: globalOpts.verbose,
          },
        );

        if (format === 'table') {
          console.log(`Status:     ${data.status}`);
          console.log(`Progress:   ${data.progress}%`);

          if (data.summary) {
            console.log(`\n── Summary ──`);
            console.log(`Records:    ${formatCount(data.summary.totalRecords)}`);
            console.log(`Matched:    ${formatCount(data.summary.matchedRecords)}`);
            console.log(`Match Rate: ${Number(data.summary.matchRate).toFixed(1)}%`);
            console.log(`Time:       ${formatCount(data.summary.executionTimeMs)}ms`);
          }

          if (data.metricSummary) {
            console.log(
              `\n── Metric: ${safeLine(data.metricSummary.targetVariable)} (${safeLine(data.metricSummary.aggregationType)}) ──`,
            );
            console.log(`Baseline:   ${String(data.metricSummary.baselineValue)}`);
            console.log(`Simulated:  ${String(data.metricSummary.simulatedValue)}`);
            console.log(
              `Delta:      ${signPrefix(data.metricSummary.delta)}${String(data.metricSummary.delta)}`,
            );
            const change = Number(data.metricSummary.deltaPercentage);
            console.log(`Change:     ${change > 0 ? '+' : ''}${change.toFixed(1)}%`);

            // The extremes are null for COUNT: the per-record difference is only -1, 0 or +1,
            // so "the record that moved most" is not a question that applies. Keep the row and
            // blank the value, the way this package already renders an absent value elsewhere.
            // The server's CSV keeps the column too, though it writes an empty cell rather than
            // a dash.
            //
            // Measured sits with the values, not with the counts above it. It is what AVG
            // divides by, not the denominator of the three change counts — those run over
            // every processed record while Measured counts only records where the variable is
            // present in both versions, so Metric Values Changed can exceed it.
            //
            // The first count is named for the metric so that it is not read as the number of
            // records whose decision changed, which Decision Changes below reports.
            const dist = data.metricSummary.distribution;
            if (dist) {
              console.log(`\n── Distribution ──`);
              console.log(`Metric Values Changed: ${formatCount(dist.changedRecords)}`);
              console.log(`Increased:             ${formatCount(dist.increasedRecords)}`);
              console.log(`Decreased:             ${formatCount(dist.decreasedRecords)}`);
              console.log(
                `Largest +:             ${dist.largestIncrease === null ? '–' : `${signPrefix(dist.largestIncrease)}${String(dist.largestIncrease)}`}`,
              );
              console.log(
                `Largest -:             ${dist.largestDecrease === null ? '–' : String(dist.largestDecrease)}`,
              );
              console.log(`Measured:              ${formatCount(dist.measuredRecords)}`);
            }
          }

          if (data.policyImpact?.comparison) {
            const diff = data.policyImpact.comparison.difference;
            console.log(`\n── Impact ──`);
            console.log(
              `Matched Δ:  ${diff.matchedCountDelta > 0 ? '+' : ''}${formatCount(diff.matchedCountDelta)}`,
            );
            const rateDelta = Number(diff.matchedRateDelta);
            console.log(`Rate Δ:     ${rateDelta > 0 ? '+' : ''}${rateDelta.toFixed(1)}%`);
            console.log(
              `Metric Δ:   ${signPrefix(diff.metricValueDelta)}${String(diff.metricValueDelta)}`,
            );
          }

          // A record's decision can change while the metric stays the same, so these counts
          // stand apart from the distribution above. Action parameters were written by a user,
          // so they are printed as JSON that cannot drive the terminal.
          if (data.decisionChanges) {
            const changes = data.decisionChanges;
            console.log(`\n── Decision Changes ──`);
            console.log(`Decisions Changed: ${formatCount(changes.changedRecords)}`);
            if (changes.effects.length === 0) {
              console.log('No effects changed.');
            } else {
              printTable(
                ['Direction', 'Action', 'Parameters', 'Records'],
                changes.effects.map((e) => [
                  DIRECTION_LABELS[e.direction] ?? e.direction,
                  e.action.type,
                  safeJson(e.action.parameters ?? {}),
                  formatCount(e.recordCount),
                ]),
              );
            }
          }

          if (data.ruleStats?.length) {
            console.log('');
            // No `truncate` here: it applies to every column, and cutting a metric value
            // would print a silently shortened number. Only the rule name is capped.
            printTable(
              ['Rule', 'Matched', 'Metric'],
              data.ruleStats.map((r) => [
                r.ruleName.length > 30 ? r.ruleName.substring(0, 30) + '…' : r.ruleName,
                formatCount(r.matchedCount),
                String(r.metricValue),
              ]),
            );
          }
        } else {
          printJson(data);
        }
      } catch (error) {
        printError(error);
        process.exit(1);
      }
    });

  // ── list ──
  sim
    .command('list')
    .description('List simulation history')
    .option('--status <status>', `Filter by status (${SimulationStatus.join(', ')})`)
    .option('--from <date>', START_DAY)
    .option('--to <date>', END_DAY)
    .option('--page <number>', 'Page number', '0')
    .option('--size <number>', 'Page size', '20')
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();
        const format: OutputFormat = globalOpts.format ?? 'json';

        const params: Record<string, string> = { page: opts.page, size: opts.size };
        if (opts.status) params.status = opts.status;
        if (opts.from) params.from = opts.from;
        if (opts.to) params.to = opts.to;

        const data = await apiRequest<PageResponse<SimulationHistoryResponse>>(
          'GET',
          'analytics/simulations',
          {
            apiKey: globalOpts.apiKey,
            baseUrl: globalOpts.baseUrl,
            dryRun: globalOpts.dryRun,
            verbose: globalOpts.verbose,
            params,
          },
        );

        if (format === 'table') {
          printTable(
            ['ID', 'Group', 'Target', 'Status', 'Match', 'Records', 'Created'],
            data.content.map((s) => [
              s.simulationId.substring(0, 8),
              groupLabel(s.policyGroupName, s.policyGroupArchivedAt),
              s.targetVersionName ?? '–',
              s.status,
              `${Number(s.matchRate).toFixed(1)}%`,
              String(s.totalRecords),
              utcMinute(s.createdAt),
            ]),
            { truncate: 20 },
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

  // ── cancel ──
  sim
    .command('cancel')
    .description('Cancel a running simulation')
    .requiredOption('--id <simulationId>', 'Simulation ID')
    .option('--force', 'Skip confirmation prompt')
    .addHelpText(
      'after',
      dedent`

        Only PENDING or RUNNING simulations can be canceled.
      `,
    )
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();

        if (!opts.force) {
          const { createInterface } = await import('node:readline/promises');
          const rl = createInterface({ input: process.stdin, output: process.stdout });
          const answer = await rl.question(`Cancel simulation ${opts.id}? [y/N] `);
          rl.close();
          if (answer.toLowerCase() !== 'y') {
            console.log('Canceled.');
            return;
          }
        }

        await apiRequest<void>('DELETE', apiPath`analytics/simulations/${opts.id}`, {
          apiKey: globalOpts.apiKey,
          baseUrl: globalOpts.baseUrl,
          dryRun: globalOpts.dryRun,
          verbose: globalOpts.verbose,
        });
        console.log(`✓ Simulation ${opts.id} canceled.`);
      } catch (error) {
        printError(error);
        process.exit(1);
      }
    });

  // ── export ──
  sim
    .command('export')
    .description('Export simulation results')
    .requiredOption('--id <simulationId>', 'Simulation ID')
    .option('--as <fmt>', `Exported file format: ${EXPORT_FORMATS.join(' or ')}`, 'json')
    .option('--output <path>', 'Output file path')
    .addHelpText(
      'after',
      dedent`

        Only COMPLETED simulations can be exported.

        Examples:
          $ lexq analytics simulation export --id <simId> --as csv --output results.csv
          $ lexq analytics simulation export --id <simId> --as json
      `,
    )
    .action(async (opts, command) => {
      try {
        const globalOpts = program.opts();

        await runExport(apiPath`analytics/simulations/${opts.id}/export`, fileFormat(command), {
          apiKey: globalOpts.apiKey,
          baseUrl: globalOpts.baseUrl,
          dryRun: globalOpts.dryRun,
          verbose: globalOpts.verbose,
          output: opts.output,
        });
      } catch (error) {
        printError(error);
        process.exit(1);
      }
    });

  // ══════════════════════════════════════════════════
  // Dataset
  // ══════════════════════════════════════════════════

  const dataset = analytics
    .command('dataset')
    .description('Upload datasets and download templates')
    .addHelpText(
      'after',
      dedent`

        Commands:
          upload    Upload a CSV or JSON file as a simulation dataset
          template  Download a dataset template based on version requirements
      `,
    );

  // ── upload ──
  dataset
    .command('upload')
    .description('Upload a CSV or JSON file as a simulation dataset')
    .requiredOption('--file <path>', 'Path to CSV or JSON file')
    .addHelpText(
      'after',
      dedent`

        Supported formats: CSV (with header row), JSON (array of objects).
        In CSV, a cell holding a JSON array, such as ["gold","vip"], is read as a list; quote the
        cell, as CSV requires for a value with commas.
        Use "dataset template" to generate a correctly formatted template.

        Example:
          $ lexq analytics dataset upload --file transactions.csv
      `,
    )
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();
        const filePath = opts.file as string;
        const result = await uploadDataset(readFileSync(filePath), basename(filePath), {
          apiKey: globalOpts.apiKey,
          baseUrl: globalOpts.baseUrl,
          dryRun: globalOpts.dryRun,
          verbose: globalOpts.verbose,
        });
        console.log(`✓ Dataset uploaded: ${result.path}`);
        console.log(`  File: ${result.filename} (${result.size} bytes)`);
        printJson(result);
      } catch (error) {
        printError(error);
        process.exit(1);
      }
    });

  // ── template ──
  dataset
    .command('template')
    .description('Download a dataset template based on version requirements')
    .requiredOption('--group-id <groupId>', 'Policy group ID')
    .requiredOption('--version-id <versionId>', 'Policy version ID')
    .option('--as <fmt>', `Template file format: ${EXPORT_FORMATS.join(' or ')}`, 'csv')
    .option('--output <path>', 'Output file path')
    .addHelpText(
      'after',
      dedent`

        Generates a template with all required fact columns pre-filled.

        Examples:
          $ lexq analytics dataset template --group-id <gid> --version-id <vid> --output template.csv
          $ lexq analytics dataset template --group-id <gid> --version-id <vid> --as json
      `,
    )
    .action(async (opts, command) => {
      try {
        const globalOpts = program.opts();
        const config = loadConfig();
        const baseUrl = globalOpts.baseUrl ?? config.baseUrl;
        const apiKey = globalOpts.apiKey ?? config.apiKey;

        if (!apiKey) {
          throw new Error('Not authenticated. Run "lexq auth login" first.');
        }

        const fmt = fileFormat(command);
        const url = new URL(
          apiPath`analytics/groups/${opts.groupId}/versions/${opts.versionId}/dataset-template`,
          baseUrl.endsWith('/') ? baseUrl : baseUrl + '/',
        );
        url.searchParams.set('format', fmt);

        const response = await fetch(url.toString(), {
          headers: { 'X-API-KEY': apiKey, Accept: '*/*' },
        });

        if (!response.ok) throw await refusal(response);

        const text = await readFileText(response, true);

        if (opts.output) {
          writeFileSync(opts.output as string, text, 'utf-8');
          console.log(`✓ Template saved to ${opts.output}`);
        } else {
          // As with an export: escaped on a terminal, unescaped when piped or redirected.
          console.log(process.stdout.isTTY ? safeFile(text) : text);
        }
      } catch (error) {
        printError(error);
        process.exit(1);
      }
    });
}

// ── Helpers ──

/**
 * The '+' shown in front of a positive metric value, or '' for zero and negatives — a negative
 * already prints its own '-'.
 *
 * The sign is read from the value's digits rather than compared with `> 0`. A metric value is
 * an exact decimal, so one too long for an IEEE-754 double arrives as a preserved number whose
 * text is exact but which is not a `number`: comparing it converts first, which rounds, and
 * throws outright when the exponent is out of a double's range.
 */
function signPrefix(value: number | LosslessNumber): string {
  const text = String(value);
  if (text.startsWith('-')) return '';
  // Zero in every spelling — "0", "0.000", "0e10" — has no significant digit before the
  // exponent, and gets no '+'.
  const significand = text.split(/[eE]/)[0] ?? '';
  return /[1-9]/.test(significand) ? '+' : '';
}

/** The words the console uses for a decision change's direction. */
const DIRECTION_LABELS: Record<string, string> = { ADDED: 'Added', REMOVED: 'Removed' };

function resolveBody(opts: Record<string, string | boolean | undefined>): Record<string, unknown> {
  if (opts.file) {
    const raw = readFileSync(opts.file as string, 'utf-8');
    return parseJson(raw) as Record<string, unknown>;
  }
  if (opts.json) {
    return parseJson(opts.json as string) as Record<string, unknown>;
  }
  return {};
}
