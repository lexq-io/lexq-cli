import { type Command } from 'commander';
import dedent from 'dedent';
import { apiRequest } from '@/lib/api-client';
import { apiPath } from '@/lib/api-path';
import { utcMinute } from '@/lib/dates';
import { exit } from '@/lib/exit';
import { EXPORT_FORMATS, fileFormat, runExport } from '@/lib/export';
import { formatCount } from '@/lib/format-count';
import { printJson, printTable, printError, type OutputFormat } from '@/lib/output';
import { confirm } from '@/lib/prompt';
import { safeBlock, safeJson, safeLine } from '@/lib/safe-json';
import {
  ACKNOWLEDGE_NOTE,
  ACKNOWLEDGE_ONCE_NOTE,
  OTHER_GAPS_NOTE,
  REPORT_NOTES,
  RESOLVE_NOTE,
  UNDECIDED_NOTE,
  VERIFICATION_NOTE,
  WITNESS_NOTE,
} from '@/lib/verification';
import type { PageResponse } from '@/types/api';
import { VerificationStatus } from '@/types/enums';
import type {
  AcknowledgementRequest,
  AcknowledgementResponse,
  VerificationListItem,
  VerificationReport,
  VerificationRequest,
  VerificationResponse,
  VerificationSubmitResponse,
} from '@/types/verify';

export function registerVerifyCommands(program: Command): void {
  const verify = program
    .command('verify')
    .description('LexQ Verify: check every input a version can receive')
    .addHelpText(
      'after',
      dedent`

        ${VERIFICATION_NOTE}

        Commands:
          start        Start a verification of one version (async, not billed)
          status       Check progress and results
          list         List verifications, newest first
          acknowledge  Record that the findings and undecided results were reviewed, with a reason
          export       Export the result of a completed verification
      `,
    );

  // ── start ──
  verify
    .command('start')
    .description('Start a verification of one version')
    .requiredOption('--version-id <versionId>', 'Policy version ID')
    .addHelpText(
      'after',
      dedent`

        Takes a DRAFT or a published version and checks its enabled rules. Verify the draft
        before publishing: a published version can no longer be edited.

        Not billed and not counted toward the plan's usage. Poll with "lexq verify status".

        Example:
          $ lexq verify start --version-id <vid>
      `,
    )
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();
        const data = await apiRequest<VerificationSubmitResponse>('POST', 'verifications', {
          apiKey: globalOpts.apiKey,
          baseUrl: globalOpts.baseUrl,
          dryRun: globalOpts.dryRun,
          verbose: globalOpts.verbose,
          body: { versionId: opts.versionId } satisfies VerificationRequest,
        });
        printJson(data);
      } catch (error) {
        printError(error);
        await exit(1);
      }
    });

  // ── status ──
  verify
    .command('status')
    .description('Get verification status and results')
    .requiredOption('--id <verificationId>', 'Verification ID')
    .addHelpText(
      'after',
      dedent`

        Statuses: ${VerificationStatus.join(', ')}

        Once it is COMPLETED, summary has the counts and report has the details:

        - gap: ${REPORT_NOTES.gap}
        - rules: ${REPORT_NOTES.rules}
        - conflicts: ${REPORT_NOTES.conflicts}
        - alwaysLosingRules: ${REPORT_NOTES.alwaysLosingRules}
        - inputBlock: ${REPORT_NOTES.inputBlock}

        ${WITNESS_NOTE}

        ${UNDECIDED_NOTE}

        ${RESOLVE_NOTE}

        Example:
          $ lexq verify status --id <verificationId> --format table
      `,
    )
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();
        const format: OutputFormat = globalOpts.format ?? 'json';

        const data = await apiRequest<VerificationResponse>(
          'GET',
          apiPath`verifications/${opts.id}`,
          {
            apiKey: globalOpts.apiKey,
            baseUrl: globalOpts.baseUrl,
            dryRun: globalOpts.dryRun,
            verbose: globalOpts.verbose,
          },
        );

        if (format === 'table') printVerification(data);
        else printJson(data);
      } catch (error) {
        printError(error);
        await exit(1);
      }
    });

  // ── list ──
  verify
    .command('list')
    .description('List verifications, newest first')
    .option('--version-id <versionId>', 'Filter by policy version')
    .option('--page <number>', 'Page number', '0')
    .option('--size <number>', 'Page size', '20')
    .addHelpText(
      'after',
      dedent`

        Each item has the status and the counts. "lexq verify status" has the details.

        Examples:
          $ lexq verify list --version-id <vid>
          $ lexq verify list --format table
      `,
    )
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();
        const format: OutputFormat = globalOpts.format ?? 'json';

        const params: Record<string, string> = { page: opts.page, size: opts.size };
        if (opts.versionId) params.versionId = opts.versionId;

        const data = await apiRequest<PageResponse<VerificationListItem>>('GET', 'verifications', {
          apiKey: globalOpts.apiKey,
          baseUrl: globalOpts.baseUrl,
          dryRun: globalOpts.dryRun,
          verbose: globalOpts.verbose,
          params,
        });

        if (format === 'table') {
          printTable(
            ['ID', 'Group', 'Version', 'Status', 'Result', 'Acknowledged By', 'Created'],
            data.content.map((v) => [
              v.verificationId.substring(0, 8),
              v.groupName,
              v.versionName,
              v.status,
              resultLabel(v),
              v.acknowledgedByName ?? '–',
              utcMinute(v.createdAt),
            ]),
            // Wide enough for an acknowledgement made with an API key, whose name ends with its
            // owner: `API Key lexq_us_...ab12 (Kim)`.
            { truncate: 40 },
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

  // ── acknowledge ──
  verify
    .command('acknowledge')
    .description('Record that the findings and undecided results were reviewed, with a reason')
    .requiredOption('--id <verificationId>', 'Verification ID')
    .requiredOption(
      '--reason <reason>',
      'The reason given by the person who decided to keep the rules as they are',
    )
    .option('--force', 'Skip confirmation prompt')
    .addHelpText(
      'after',
      dedent`

        ${ACKNOWLEDGE_NOTE}

        ${OTHER_GAPS_NOTE}

        ${ACKNOWLEDGE_ONCE_NOTE}

        Example:
          $ lexq verify acknowledge --id <verificationId> \
              --reason "Guest orders get no discount on purpose" --force
      `,
    )
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();

        await confirm(
          `Acknowledge verification ${opts.id}? This cannot be undone.`,
          opts.force || globalOpts.dryRun,
        );

        const data = await apiRequest<AcknowledgementResponse>(
          'POST',
          apiPath`verifications/${opts.id}/acknowledgement`,
          {
            apiKey: globalOpts.apiKey,
            baseUrl: globalOpts.baseUrl,
            dryRun: globalOpts.dryRun,
            verbose: globalOpts.verbose,
            body: { reason: opts.reason } satisfies AcknowledgementRequest,
          },
        );
        printJson(data);
      } catch (error) {
        printError(error);
        await exit(1);
      }
    });

  // ── export ──
  verify
    .command('export')
    .description('Export the result of a completed verification')
    .requiredOption('--id <verificationId>', 'Verification ID')
    .option('--as <fmt>', `Exported file format: ${EXPORT_FORMATS.join(' or ')}`, 'json')
    .option('--output <path>', 'Output file path')
    .addHelpText(
      'after',
      dedent`

        Only COMPLETED verifications can be exported.

        JSON has everything "lexq verify status" returns. CSV has a section for each part of
        the result, with rule names, and leaves out the inputs found (witness).

        Examples:
          $ lexq verify export --id <verificationId> --as csv --output verification.csv
          $ lexq verify export --id <verificationId> --as json
      `,
    )
    .action(async (opts, command) => {
      try {
        const globalOpts = program.opts();

        await runExport(apiPath`verifications/${opts.id}/export`, fileFormat(command), {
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

// ── Helpers ──

/**
 * What a verification came to, in a few words. The number counts the findings and the undecided
 * results. A verification that ran before a check was added has no answer to that check, so it does
 * not count for the deploy gate and cannot be acknowledged, and the version has to be verified again.
 */
function resultLabel({
  summary,
  acknowledgedAt,
}: Pick<VerificationListItem, 'summary' | 'acknowledgedAt'>): string {
  if (!summary) return '–';
  if (summary.inputBlockReason) return 'Accepts no input';
  if (summary.alwaysLosingRuleCount === null) return 'Verify again';
  const gapFound = !['NO_GAP', 'UNKNOWN', null].includes(summary.gapOutcome);
  const items =
    (gapFound ? 1 : 0) +
    summary.unreachableRuleCount +
    summary.conflictCount +
    summary.alwaysLosingRuleCount +
    summary.unknownCount;
  if (items === 0) return 'No findings';
  return `${formatCount(items)} ${acknowledgedAt ? 'acknowledged' : 'to review'}`;
}

/** The table view of one verification. Names, fact keys and values were written by users. */
function printVerification(v: VerificationResponse): void {
  console.log(`Status:       ${v.status}`);
  console.log(`Group:        ${safeLine(v.groupName)}`);
  console.log(`Version:      ${safeLine(v.versionName)}`);
  if (v.errorMessage) {
    console.log(`Error:        ${safeLine(`${v.errorCode} ${v.errorMessage}`)}`);
  }
  if (v.summary) {
    // The count is 0 for a version that accepts no input: its rules were not checked.
    if (!v.summary.inputBlockReason) {
      console.log(`Rules:        ${formatCount(v.summary.ruleCount)}`);
    }
    console.log(`Result:       ${resultLabel(v)}`);
  }
  if (v.acknowledgedAt) {
    console.log(
      `Acknowledged: ${safeLine(v.acknowledgedByName ?? '–')}, ${utcMinute(v.acknowledgedAt)}`,
    );
    // A reason can have several lines. The indent keeps each of them from passing for a line of
    // this view.
    const reason = safeBlock(v.acknowledgedReason ?? '–').replaceAll('\n', '\n              ');
    console.log(`Reason:       ${reason}`);
  }
  if (v.report) printReport(v.report);
}

/**
 * Every check with what it found, so that a check without findings is seen to have run. A gap and
 * a rule pair are printed as lines, not in a table: they come with an example input, which can be
 * wider than the terminal, and a table pads every row to its widest cell.
 */
function printReport(report: VerificationReport): void {
  if (report.inputBlock) {
    const { reason, key, ruleId, ruleName } = report.inputBlock;
    const rule = ruleName ?? ruleId;
    console.log(`\nThis version cannot accept any input: ${reason}`);
    if (key) console.log(`Fact: ${safeLine(key)}`);
    if (rule) console.log(`Rule: ${safeLine(rule)}`);
    return;
  }

  const nameOf = ruleNames(report.rules);
  const { gap } = report;

  printSection('Inputs that match no rule', gap && gap.outcome !== 'NO_GAP' ? [gap] : [], (gaps) =>
    printFields(
      gaps.map((g) => {
        const isNullGap = g.outcome === 'NULL_GAP';
        return {
          Outcome: g.outcome,
          'Null facts': isNullGap ? nullFactsOf(g) : null,
          Undecided: isNullGap ? null : g.unknownReason,
          Example: inputOf(g),
        };
      }),
    ),
  );
  printSection(
    'Rules that no input can match',
    report.rules.filter((r) => r.reach !== 'REACHABLE'),
    (rules) =>
      printTable(
        ['Rule', 'Undecided'],
        rules.map((r) => [nameOf(r.ruleId), r.unknownReason ?? '–']),
      ),
  );
  printSection('Rule pairs whose order may change the result', report.conflicts, (pairs) =>
    printFields(
      pairs.map((c) => ({
        First: nameOf(c.firstRuleId),
        Then: nameOf(c.secondRuleId),
        Facts: c.keys.join(', '),
        Undecided: c.unknownReason,
        Example: inputOf(c),
      })),
    ),
  );
  printSection('Rules that match but never fire', report.alwaysLosingRules, (rules) =>
    printTable(
      ['Rule', 'Mutex Group', 'Undecided'],
      rules.map((r) => [nameOf(r.ruleId), r.mutexGroup, r.unknownReason ?? '–']),
    ),
  );
}

/**
 * Gives the name of a rule by its ID. Rules can share a name, so the start of the ID follows a name
 * that more than one rule has.
 */
function ruleNames(rules: VerificationReport['rules']): (ruleId: string) => string {
  const uses = new Map<string, number>();
  for (const { ruleName } of rules) uses.set(ruleName, (uses.get(ruleName) ?? 0) + 1);
  const names = new Map(
    rules.map(({ ruleId, ruleName }) => [
      ruleId,
      uses.get(ruleName) === 1 ? ruleName : `${ruleName} (${ruleId.substring(0, 8)})`,
    ]),
  );
  return (ruleId) => names.get(ruleId) ?? ruleId;
}

/** One check of the report. `items` is null when the verification ran before the check was added. */
function printSection<T>(title: string, items: T[] | null, print: (items: T[]) => void): void {
  console.log(`\n── ${title} ──`);
  if (items === null) console.log('Not checked by this verification. Verify again to check it.');
  else if (items.length === 0) console.log('None');
  else print(items);
}

/** Each item as one line per field, without the empty fields, and a blank line between items. */
function printFields(items: Array<Record<string, string | null>>): void {
  const blocks = items.map((item) =>
    Object.entries(item)
      .filter(([, value]) => value)
      .map(([label, value]) => `${`${label}:`.padEnd(14)}${safeLine(value ?? '')}`)
      .join('\n'),
  );
  console.log(blocks.join('\n\n'));
}

/**
 * The facts for which a null alone is enough. A NULL_GAP is a gap that was found: its
 * `unknownReason` says that this list may be incomplete, not that the gap is undecided.
 */
function nullFactsOf(gap: { nullFields: string[]; unknownReason: string | null }): string {
  const facts = gap.nullFields.join(', ');
  if (!gap.unknownReason) return facts;
  return `${facts || 'none found'} (may be incomplete: ${gap.unknownReason})`;
}

function inputOf(item: {
  witness: Record<string, unknown> | null;
  witnessOmitted: boolean;
}): string | null {
  if (item.witness) return safeJson(item.witness);
  return item.witnessOmitted ? '(left out)' : null;
}
