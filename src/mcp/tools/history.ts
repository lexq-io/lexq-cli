import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { CallApi } from './_shared';
import { READ_ONLY, paginationParams, titled, toolInput } from './_shared';
import { END_DAY, START_DAY } from '@/lib/dates';
import { STATS_DEFAULT_WINDOW_DAYS, STATS_MAX_WINDOW_DAYS } from '@/types/constants';
import { ApiExecutionStatus } from '@/types/enums';
import { apiPath } from '@/lib/api-path';

export function registerHistoryTools(server: McpServer, callApi: CallApi): void {
  server.registerTool(
    'lexq_history_list',
    {
      ...titled('List Execution History', READ_ONLY),
      description: `List policy execution history. Shows trace ID, group, version, status, match result, and latency. Without dates the window is the last ${STATS_DEFAULT_WINDOW_DAYS} days through today, in the organization time zone, so an empty list says nothing about older executions. To see those, pass startDate; how far back the list goes depends on the organization's plan. With endDate alone, the window is the last ${STATS_DEFAULT_WINDOW_DAYS} days through that date. A search with traceId has no default window.`,
      inputSchema: toolInput({
        page: z.number().int().min(0).default(0).describe('Page number'),
        size: z.number().int().min(1).max(100).default(20).describe('Page size'),
        traceId: z.string().optional().describe('Filter by trace ID'),
        groupId: z.string().uuid().optional().describe('Filter by policy group'),
        versionId: z.string().uuid().optional().describe('Filter by version'),
        status: z.enum(ApiExecutionStatus).optional().describe('Filter by execution status'),
        startDate: z.string().optional().describe(START_DAY),
        endDate: z.string().optional().describe(END_DAY),
      }),
    },
    async ({ page, size, traceId, groupId, versionId, status, startDate, endDate }) => {
      const params: Record<string, string> = paginationParams(page, size);
      if (traceId) params.traceId = traceId;
      if (groupId) params.policyGroupId = groupId;
      if (versionId) params.versionId = versionId;
      if (status) params.status = status;
      if (startDate) params.startDate = startDate;
      if (endDate) params.endDate = endDate;
      return callApi('GET', 'execution/history', { params });
    },
  );

  server.registerTool(
    'lexq_history_get',
    {
      ...titled('Get Execution Detail', READ_ONLY),
      description:
        'Get full execution detail including requestFacts, requestContexts, resultTraces, and decisionTraces.',
      inputSchema: toolInput({
        traceId: z.string().uuid().describe('Trace ID from execution history'),
      }),
    },
    async ({ traceId }) => callApi('GET', apiPath`execution/history/${traceId}`),
  );

  server.registerTool(
    'lexq_history_stats',
    {
      ...titled('Execution Statistics', READ_ONLY),
      description: `Get execution KPIs: total executions, success/no-match/failure counts, success rate (a percentage from 0 to 100), and average latency. Without dates the window is the last ${STATS_DEFAULT_WINDOW_DAYS} days through today, in the organization time zone. At most ${STATS_MAX_WINDOW_DAYS} days per call; a longer range is rejected with AN-039. startDate alone runs through today.`,
      inputSchema: toolInput({
        groupId: z.string().uuid().optional().describe('Filter by policy group'),
        startDate: z.string().optional().describe(START_DAY),
        endDate: z.string().optional().describe(END_DAY),
      }),
    },
    async ({ groupId, startDate, endDate }) => {
      const params: Record<string, string> = {};
      if (groupId) params.policyGroupId = groupId;
      if (startDate) params.startDate = startDate;
      if (endDate) params.endDate = endDate;
      return callApi('GET', 'execution/history/stats', { params });
    },
  );
}
