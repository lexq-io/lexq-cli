import type { McpServer } from '@modelcontextprotocol/server';
import dedent from 'dedent';
import { z } from 'zod';
import type { CallApi, McpToolResult } from './_shared';
import {
  ADDITIVE,
  DESTRUCTIVE,
  EXPORT_LIMIT_NOTE,
  MAX_EXPORT_CHARS,
  READ_ONLY,
  limitExport,
  paginationParams,
  titled,
  toolInput,
} from './_shared';
import { apiPath } from '@/lib/api-path';
import { CONSOLE_URL } from '@/lib/console';
import { EXPORT_FORMATS } from '@/lib/export';
import { formatCount } from '@/lib/format-count';
import { parseJson, stringifyJson } from '@/lib/lossless-json';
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

export function registerVerifyTools(server: McpServer, callApi: CallApi): void {
  server.registerTool(
    'lexq_verify_start',
    {
      ...titled('Start Verification', ADDITIVE),
      description: `Start a verification of one version. ${VERIFICATION_NOTE} Takes a DRAFT or a published version and checks its enabled rules. Asynchronous: poll with lexq_verify_status. Not billed and not counted toward the plan's usage.`,
      inputSchema: toolInput({
        versionId: z.string().uuid().describe('Version ID to verify'),
      }),
    },
    async ({ versionId }) => callApi('POST', 'verifications', { body: { versionId } }),
  );

  server.registerTool(
    'lexq_verify_status',
    {
      ...titled('Get Verification Status', READ_ONLY),
      description: dedent`
        Get the status of a verification and, once it is COMPLETED, its result. Poll until status is COMPLETED or FAILED (see errorCode and errorMessage). summary has the counts and report has the details:
        - gap: ${REPORT_NOTES.gap}
        - rules: ${REPORT_NOTES.rules}
        - conflicts: ${REPORT_NOTES.conflicts}
        - alwaysLosingRules: ${REPORT_NOTES.alwaysLosingRules}
        - inputBlock: ${REPORT_NOTES.inputBlock}

        ${WITNESS_NOTE} ${UNDECIDED_NOTE} ${RESOLVE_NOTE}

        When the result is longer than ${formatCount(MAX_EXPORT_CHARS)} characters, report.conflicts is left out, or the whole report if that is not enough, and a second text block says so. If the call fails because the result is too large, lexq_verify_list still has the status and the counts.
      `,
      inputSchema: toolInput({
        verificationId: z.string().uuid().describe('Verification ID from lexq_verify_start'),
      }),
    },
    async ({ verificationId }) =>
      shortenLongResult(
        await callApi('GET', apiPath`verifications/${verificationId}`),
        verificationId,
      ),
  );

  server.registerTool(
    'lexq_verify_list',
    {
      ...titled('List Verifications', READ_ONLY),
      description:
        'List verifications, newest first, for all versions or for one. Each item has the status and the counts (summary), without the report. Use lexq_verify_status for the report.',
      inputSchema: toolInput({
        versionId: z.string().uuid().optional().describe('Filter by version ID'),
        page: z.number().int().min(0).default(0).describe('Page number'),
        size: z.number().int().min(1).max(100).default(20).describe('Page size'),
      }),
    },
    async ({ versionId, page, size }) => {
      const params: Record<string, string> = paginationParams(page, size);
      if (versionId) params.versionId = versionId;
      return callApi('GET', 'verifications', { params });
    },
  );

  server.registerTool(
    'lexq_verify_acknowledge',
    {
      ...titled('Acknowledge Verification', DESTRUCTIVE),
      description: `Acknowledge the result of a verification with a reason. ${ACKNOWLEDGE_NOTE} Use this after the user has seen each finding and undecided result and has given the reason. ${OTHER_GAPS_NOTE} ${ACKNOWLEDGE_ONCE_NOTE}`,
      inputSchema: toolInput({
        verificationId: z.string().uuid().describe('Verification ID'),
        reason: z
          .string()
          .min(1)
          .describe(
            'The reason given by the person who decided to keep the rules as they are (required)',
          ),
      }),
    },
    async ({ verificationId, reason }) =>
      callApi('POST', apiPath`verifications/${verificationId}/acknowledgement`, {
        body: { reason },
      }),
  );

  server.registerTool(
    'lexq_verify_export',
    {
      ...titled('Export Verification Result', READ_ONLY),
      description: `Export the result of a COMPLETED verification; one that has not completed is rejected. JSON has everything lexq_verify_status returns. CSV has a section for each part of the result, with rule names, and leaves out the inputs found (witness). Returns the file contents as text. ${EXPORT_LIMIT_NOTE}`,
      inputSchema: toolInput({
        verificationId: z.string().uuid().describe('Verification ID'),
        format: z.enum(EXPORT_FORMATS).default('json').describe('Export format'),
      }),
    },
    async ({ verificationId, format }) =>
      limitExport(
        await callApi('GET', apiPath`verifications/${verificationId}/export`, {
          params: { format },
        }),
        downloadCommand(verificationId, format),
        format === 'json'
          ? 'CSV can be shorter, because it leaves out the inputs found, but has the same limit.'
          : undefined,
      ),
  );
}

const downloadCommand = (verificationId: string, format: string) =>
  `lexq verify export --id ${verificationId} --as ${format} --output <file>`;

/**
 * Shortens an answer that is longer than an export may be. A report can list thousands of rule
 * pairs, each with an input, so the pairs are left out first, and the whole report only when the
 * answer is still too long. The status, the counts, and the acknowledgement always stay. The second
 * text block says what is missing, so that its absence is not read as a verification without
 * findings.
 */
function shortenLongResult(result: McpToolResult, verificationId: string): McpToolResult {
  const [first, ...others] = result.content;
  if (result.isError || !first || first.text.length <= MAX_EXPORT_CHARS) return result;

  const { report, ...rest } = parseJson(first.text) as { report?: object | null };
  if (!report) return result;

  const withoutPairs =
    stringifyJson({ ...rest, report: { ...report, conflicts: undefined } }, 2) ?? '';
  const [missing, text] =
    withoutPairs.length <= MAX_EXPORT_CHARS
      ? ['list of rule pairs (report.conflicts)', withoutPairs]
      : ['report', stringifyJson(rest, 2) ?? ''];

  const note = [
    `The ${missing} is left out: with it, this answer is ${formatCount(first.text.length)} characters long, and this tool returns at most ${formatCount(MAX_EXPORT_CHARS)}.`,
    'The counts in summary cover the whole report.',
    `To read the whole report, open the version in the LexQ console (${CONSOLE_URL}) or download it with \`${downloadCommand(verificationId, 'json')}\`.`,
    'lexq_verify_export with format csv can be shorter, because it leaves out the inputs found, but has the same limit.',
  ].join(' ');
  return {
    content: [{ type: 'text', text }, { type: 'text', text: note }, ...others],
  };
}
