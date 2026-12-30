import { REPLAY_WINDOW_MAX_RECORDS } from '@/types/constants';
import { DRY_RUN_LIMIT_NOTE } from '@/lib/dry-run-limit';
import { SINGLE_REPLAY_FAILED_NOTE, WINDOW_REPLAY_FAILED_NOTE } from '@/lib/failed-executions';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { CallApi } from './_shared';
import {
  READ_ONLY,
  DESTRUCTIVE,
  EXPORT_LIMIT_NOTE,
  limitExport,
  paginationParams,
  titled,
  toolInput,
} from './_shared';
import { EXPORT_FORMATS } from '@/lib/export';
import { WINDOW_END_DAY, WINDOW_START_DAY } from '@/lib/dates';
import { apiPath } from '@/lib/api-path';

export function registerReplayTools(server: McpServer, callApi: CallApi): void {
  server.registerTool(
    'lexq_replay_decision',
    {
      ...titled('Replay a Decision', READ_ONLY),
      description: `Re-evaluate a past execution (traceId) against a candidate version and return the decision diff (decisionChanged, effect changes, fired rules) plus a determinism verdict. Synchronous. ${SINGLE_REPLAY_FAILED_NOTE} ${DRY_RUN_LIMIT_NOTE} A replay sends no webhook, notification, or event: rule actions produce no outward effects.`,
      inputSchema: toolInput({
        traceId: z.string().describe('Trace ID of the past execution to replay'),
        candidateVersionId: z.string().uuid().describe('Version to re-evaluate against'),
      }),
    },
    async ({ traceId, candidateVersionId }) =>
      callApi('POST', 'replay/decisions', { body: { traceId, candidateVersionId } }),
  );

  server.registerTool(
    'lexq_replay_start',
    {
      ...titled('Start Window Replay (Blast Radius)', DESTRUCTIVE),
      description:
        'Submit an async job that replays a date window of past executions against a candidate version and measures the blast radius (how many decisions change). Billed per replayed record (REPLAY metric); VIEWER role cannot submit. Poll with lexq_replay_status.',
      inputSchema: toolInput({
        candidateVersionId: z.string().uuid().describe('Version to re-evaluate against'),
        from: z.string().describe(WINDOW_START_DAY),
        to: z.string().describe(WINDOW_END_DAY),
        maxRecords: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe(
            `Sample cap (server default applies; hard cap ${REPLAY_WINDOW_MAX_RECORDS / 1000}k)`,
          ),
      }),
    },
    async ({ candidateVersionId, from, to, maxRecords }) =>
      callApi('POST', 'replay/jobs', { body: { candidateVersionId, from, to, maxRecords } }),
  );

  server.registerTool(
    'lexq_replay_status',
    {
      ...titled('Get Replay Job Status', READ_ONLY),
      description: `Poll a window replay job. RUNNING shows progress 0–100; COMPLETED fills summary, changedCount, changedSamples and exportedChangedCount; FAILED carries errorCode and errorMessage. changedCount counts every replayed execution whose decision changed; changedSamples lists them only up to a limit, and is null when it lists none. The file from lexq_replay_export can list more, and exportedChangedCount is how many it lists. capped=true means the window had more executions than the sample cap (maxRecords), so only part was replayed. ${WINDOW_REPLAY_FAILED_NOTE}`,
      inputSchema: toolInput({
        jobId: z.string().uuid().describe('Replay job ID from lexq_replay_start'),
      }),
    },
    async ({ jobId }) => callApi('GET', apiPath`replay/jobs/${jobId}`),
  );

  server.registerTool(
    'lexq_replay_list',
    {
      ...titled('List Replay Jobs', READ_ONLY),
      description:
        'List window replay job history (reverse-chronological). Lightweight items — use lexq_replay_status for summary and changed samples.',
      inputSchema: toolInput({
        page: z.number().int().min(0).default(0).describe('Page number'),
        size: z.number().int().min(1).max(100).default(20).describe('Page size'),
      }),
    },
    async ({ page, size }) =>
      callApi('GET', 'replay/jobs', { params: paginationParams(page, size) }),
  );

  server.registerTool(
    'lexq_replay_cancel',
    {
      ...titled('Cancel Replay Job', DESTRUCTIVE),
      description:
        'Cancel a PENDING or RUNNING window replay job. Other states are rejected. VIEWER role cannot cancel.',
      inputSchema: toolInput({
        jobId: z.string().uuid().describe('Replay job ID'),
      }),
    },
    async ({ jobId }) => callApi('POST', apiPath`replay/jobs/${jobId}/cancel`),
  );

  server.registerTool(
    'lexq_replay_export',
    {
      ...titled('Export Replay Result', READ_ONLY),
      description: `Export a COMPLETED window replay job; a job that has not completed is rejected. Both formats carry the execution counts, the effect blast radius and the changed samples, the last two with each action's parameters. In CSV, each of the three is a separate section with fixed columns; JSON keeps the parameters as an object, including any that have no CSV column. The file can list more changed samples than lexq_replay_status returns. changedCount is how many decisions changed, and exportedChangedCount is how many of those the file lists, which can be fewer. Returns the file contents as text. ${EXPORT_LIMIT_NOTE}`,
      inputSchema: toolInput({
        jobId: z.string().uuid().describe('Replay job ID'),
        format: z.enum(EXPORT_FORMATS).default('json').describe('Export format'),
      }),
    },
    async ({ jobId, format }) =>
      limitExport(
        await callApi('GET', apiPath`replay/jobs/${jobId}/export`, { params: { format } }),
        `lexq replay export --id ${jobId} --as ${format} --output <file>`,
        format === 'json'
          ? 'Pass format csv, which is usually shorter, or call lexq_replay_status for the summary and the first changed samples, which can be long too.'
          : 'Call lexq_replay_status for the summary and the first changed samples, which can be long too.',
      ),
  );
}
