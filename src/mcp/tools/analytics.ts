import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import dedent from 'dedent';
import type { CallApi } from './_shared';
import {
  READ_ONLY,
  ADDITIVE,
  DESTRUCTIVE,
  EXPORT_LIMIT_NOTE,
  limitExport,
  paginationParams,
  titled,
  toolInput,
} from './_shared';
import { parseJson, stringifyJson } from '@/lib/lossless-json';
import { EXPORT_FORMATS } from '@/lib/export';
import { END_DAY, START_DAY } from '@/lib/dates';
import { DEFAULT_SIMULATION_RECORDS, MAX_SIMULATION_RECORDS } from '@/types/constants';
import { DRY_RUN_LIMIT_NOTE } from '@/lib/dry-run-limit';
import {
  type SimulationDatasetSource,
  SimulationMetricType,
  SimulationStatus,
} from '@/types/enums';
import { apiPath } from '@/lib/api-path';

/**
 * The dataset source of an uploaded file. Typed against the generated enum, so a name the server
 * stops using fails the type check instead of staying in the tool descriptions.
 */
export const UPLOADED_DATASET_SOURCE: SimulationDatasetSource = 'UPLOADED_FILE';

/** The aggregations that read the value of the metric's fact. COUNT does not. */
const FACT_AGGREGATIONS = SimulationMetricType.filter((t) => t !== 'COUNT');

/** The dataset block an upload tool appends, ready to paste into lexq_simulation_start. */
export function datasetBlock(path: string): { type: 'text'; text: string } {
  const dataset = { type: 'UPLOADED', source: UPLOADED_DATASET_SOURCE, path };
  return {
    type: 'text',
    text: 'Ready-to-use dataset block for lexq_simulation_start:\n' + stringifyJson({ dataset }, 2),
  };
}

/** The contexts argument of the two dry-run tools. */
const CONTEXTS_ARG =
  'JSON string of the contexts object your application sends with an execution request, e.g. ' +
  '{"channel":"web"}. A dry run evaluates only the version IDs you pass, so contexts.trafficKey ' +
  'never selects a version. Omit it to send no contexts.';

export function registerAnalyticsTools(server: McpServer, callApi: CallApi): void {
  // ── Dry Run ──

  server.registerTool(
    'lexq_dry_run',
    {
      ...titled('Dry Run', READ_ONLY),
      description: dedent`
        Execute a single dry run against a version. Tests how rules evaluate given input facts without side effects. ${DRY_RUN_LIMIT_NOTE}
        
        Returns:
          inputFacts        — the facts object you sent
          inputContexts     — the contexts object you sent ({} when you sent none)
          mutatedFacts      — input facts changed by rule actions (e.g. MUTATE_FACT reduces paymentAmount)
          generatedVariables — keys that rule actions added (e.g. a SET_FACT target the request did not send), plus {targetVar}__delta for each MUTATE_FACT target whose value changed. The delta is the final value minus the value sent. A fact changed only by SET_FACT or BLOCK gets no __delta.
          executionTraces   — per-rule match status
          decisionTraces    — per-rule decision (SELECTED / NO_MATCH / BLOCKED / etc.)
        
        Example facts: {"paymentAmount": 100000, "customerTier": "VIP"}`,
      inputSchema: toolInput({
        versionId: z.string().uuid().describe('Policy version ID to test against'),
        facts: z.string().describe('JSON string of facts object, e.g. {"paymentAmount":100000}'),
        contexts: z.string().optional().describe(CONTEXTS_ARG),
        includeDebugInfo: z
          .boolean()
          .default(true)
          .describe('Include execution and decision traces'),
      }),
    },
    async ({ versionId, facts, contexts, includeDebugInfo }) => {
      const body: Record<string, unknown> = { facts: parseJson(facts) };
      if (contexts !== undefined) body.contexts = parseJson(contexts);
      body.includeDebugInfo = includeDebugInfo;
      return callApi('POST', apiPath`analytics/dry-run/versions/${versionId}`, { body });
    },
  );

  // ── Dry Run Compare ──

  server.registerTool(
    'lexq_dry_run_compare',
    {
      ...titled('Dry Run Compare', READ_ONLY),
      description: dedent`
        Compare dry run results between two versions using the same input facts and contexts. Useful for validating changes. ${DRY_RUN_LIMIT_NOTE}
        
        Returns:
          resultA / resultB — full DryRunResponse for each version
          diff.mutatedDiff   — changes in mutatedFacts between A and B (key → {before, after})
          diff.generatedDiff — changes in generatedVariables between A and B`,
      inputSchema: toolInput({
        versionIdA: z.string().uuid().describe('Baseline version ID'),
        versionIdB: z.string().uuid().describe('Candidate version ID'),
        facts: z.string().describe('JSON string of facts object'),
        contexts: z.string().optional().describe(CONTEXTS_ARG),
      }),
    },
    async ({ versionIdA, versionIdB, facts, contexts }) => {
      const body: Record<string, unknown> = { versionIdA, versionIdB, facts: parseJson(facts) };
      if (contexts !== undefined) body.contexts = parseJson(contexts);
      return callApi('POST', 'analytics/dry-run/compare', { body });
    },
  );

  // ── Requirements ──

  server.registerTool(
    'lexq_requirements',
    {
      ...titled('Analyze Requirements', READ_ONLY),
      description:
        'Analyze which input facts a version requires. Returns required keys, types, and an example request body.',
      inputSchema: toolInput({
        groupId: z.string().uuid().describe('Policy group ID'),
        versionId: z.string().uuid().describe('Version ID'),
      }),
    },
    async ({ groupId, versionId }) =>
      callApi('GET', apiPath`analytics/groups/${groupId}/versions/${versionId}/requirements`),
  );

  // ── Simulation ──

  server.registerTool(
    'lexq_simulation_start',
    {
      ...titled('Start Simulation', DESTRUCTIVE),
      description: dedent`
        Start an Impact Simulation against historical, uploaded, or inline data.

        body is the JSON body of the LexQ API request that starts a simulation. Dataset types and
        record limits are documented at https://docs.lexq.io/guides/simulation.

        Every record a simulation processes counts toward the plan's simulation usage, including
        records processed before a cancel. When the plan's limit is reached, a new simulation
        cannot start.

        dataset.type and dataset.source are BOTH required, and must be paired:
          HISTORICAL → source EXECUTION_LOGS, with dataset.from / dataset.to (yyyy-MM-dd, whole days
                       in the organization time zone, both inclusive)
          UPLOADED   → source ${UPLOADED_DATASET_SOURCE},  with dataset.path (the path returned by lexq_dataset_upload)
          MANUAL     → source REQUEST_BODY,   with dataset.manualData (array of fact records)

        options.maxRecords: number (max ${MAX_SIMULATION_RECORDS}). When omitted, HISTORICAL and UPLOADED run at
          most ${DEFAULT_SIMULATION_RECORDS} records and MANUAL runs every record sent.
        options.baselinePolicyVersionId: uuid (optional). The version to compare policyVersionId with: any
          version of its group that hasn't been deleted, drafts included. When omitted, the group's live
          version is used; for the fallbacks, see https://docs.lexq.io/guides/simulation#choosing-the-baseline.
        options.includeRuleStats: boolean (default false). When true, ruleStats in the lexq_simulation_status
          result lists each rule of policyVersionId that was SELECTED in at least one record. Each entry's
          matchedCount is the number of records in which that rule was SELECTED.
        options.metricConfig: optional. When omitted, the metric is Matched Records, the number of
          records in which at least one rule matched. To sum or average a fact, pass
          { "targetVariable": "<fact>", "aggregationType": ${FACT_AGGREGATIONS.map((t) => `"${t}"`).join(' | ')} }
          If that fact is registered with a type other than NUMBER, the call fails with AN-051.

        Example (uploaded dataset):
        {
          "policyVersionId": "<uuid>",
          "dataset": { "type": "UPLOADED", "source": "${UPLOADED_DATASET_SOURCE}", "path": "<path from lexq_dataset_upload>" },
          "options": { "baselinePolicyVersionId": "<uuid>", "includeRuleStats": true, "maxRecords": 10000 }
        }

        Example (historical):
        {
          "policyVersionId": "<uuid>",
          "dataset": { "type": "HISTORICAL", "source": "EXECUTION_LOGS", "from": "2026-01-01", "to": "2026-01-31" },
          "options": { "baselinePolicyVersionId": "<uuid>", "includeRuleStats": true }
        }
      `,
      inputSchema: toolInput({
        body: z.string().describe('JSON string of SimulationRequest'),
      }),
    },
    async ({ body }) => {
      const parsed: unknown = parseJson(body);
      return callApi('POST', 'analytics/simulations', { body: parsed });
    },
  );

  server.registerTool(
    'lexq_simulation_status',
    {
      ...titled('Simulation Status', READ_ONLY),
      description:
        'Get simulation status and results. Poll until status is COMPLETED, FAILED or CANCELED. FAILED carries errorCode and errorMessage. baselineFactIssues.affectedRecords is the number of processed records in which a fact that only the baseline version reads is missing or has the wrong type. When it is above 0, the comparison may be inaccurate: run the simulation again with data that has valid values for the facts in factKeys.',
      inputSchema: toolInput({
        simulationId: z.string().uuid().describe('Simulation ID'),
      }),
    },
    async ({ simulationId }) => callApi('GET', apiPath`analytics/simulations/${simulationId}`),
  );

  server.registerTool(
    'lexq_simulation_list',
    {
      ...titled('List Simulations', READ_ONLY),
      description: 'List simulation history with optional filters.',
      inputSchema: toolInput({
        page: z.number().int().min(0).default(0).describe('Page number'),
        size: z.number().int().min(1).max(100).default(20).describe('Page size'),
        status: z.enum(SimulationStatus).optional().describe('Filter by status'),
        from: z.string().optional().describe(START_DAY),
        to: z.string().optional().describe(END_DAY),
      }),
    },
    async ({ page, size, status, from, to }) => {
      const params: Record<string, string> = paginationParams(page, size);
      if (status) params.status = status;
      if (from) params.from = from;
      if (to) params.to = to;
      return callApi('GET', 'analytics/simulations', { params });
    },
  );

  server.registerTool(
    'lexq_simulation_cancel',
    {
      ...titled('Cancel Simulation', DESTRUCTIVE),
      description: 'Cancel a running or pending simulation.',
      inputSchema: toolInput({
        simulationId: z.string().uuid().describe('Simulation ID'),
      }),
    },
    async ({ simulationId }) => callApi('DELETE', apiPath`analytics/simulations/${simulationId}`),
  );

  server.registerTool(
    'lexq_simulation_export',
    {
      ...titled('Export Simulation', READ_ONLY),
      description: `Export simulation results as JSON or CSV. Returns the raw data. ${EXPORT_LIMIT_NOTE}`,
      inputSchema: toolInput({
        simulationId: z.string().uuid().describe('Simulation ID'),
        format: z.enum(EXPORT_FORMATS).default('json').describe('Export format'),
      }),
    },
    async ({ simulationId, format }) =>
      limitExport(
        await callApi('GET', apiPath`analytics/simulations/${simulationId}/export`, {
          params: { format },
        }),
        `lexq analytics simulation export --id ${simulationId} --as ${format} --output <file>`,
      ),
  );

  // ── Dataset Upload ──

  server.registerTool(
    'lexq_dataset_upload',
    {
      ...titled('Upload Dataset', ADDITIVE),
      description: dedent`
        Upload inline CSV or JSON content as a simulation dataset.
        The content is stored as a dataset, and its path is returned in the "path" field.

        To use the returned path in lexq_simulation_start, set:
          dataset: { "type": "UPLOADED", "source": "${UPLOADED_DATASET_SOURCE}", "path": "<returned path>" }

        The content travels inside the tool call, so this suits small datasets, and the hosted server at
        mcp.lexq.io limits the size of a request. For a larger file, use lexq_dataset_upload_file on the
        local server (lexq serve --mcp), or upload it with the CLI or the console and pass the returned path.

        CSV example:
        userId,paymentAmount
        user_001,150000
        user_002,50000

        In CSV, a cell holding a JSON array, such as ["gold","vip"], is read as a list; quote the cell,
        as CSV requires for a value with commas.

        JSON example: [{"userId":"user_001","paymentAmount":150000}, {"userId":"user_002","paymentAmount":50000}]
      `,
      inputSchema: toolInput({
        content: z.string().describe('CSV or JSON content as string'),
        filename: z
          .string()
          .default('dataset.csv')
          .describe('Filename with extension (.csv or .json)'),
      }),
    },
    async ({ content, filename }) => {
      const result = await callApi('POST', 'analytics/datasets/upload', {
        upload: { content, filename, fieldName: 'file' },
      });

      if (!result.isError) {
        try {
          // A CallApi that uses successResult returns the upload itself. `data.path` is read
          // too, for a host whose CallApi returns the whole response.
          const uploaded = parseJson(result.content[0]?.text ?? '{}') as {
            path?: unknown;
            data?: { path?: unknown };
          };
          const path = uploaded.data?.path ?? uploaded.path;
          if (typeof path === 'string' && path) result.content.push(datasetBlock(path));
        } catch {
          // If the path cannot be read, ignore it: the upload response is returned as is.
        }
      }

      return result;
    },
  );

  // ── Dataset Template ──

  server.registerTool(
    'lexq_dataset_template',
    {
      ...titled('Download Dataset Template', READ_ONLY),
      description:
        'Generate a sample CSV or JSON dataset for a simulation of a version. Use it to see the expected data format before uploading a dataset. It has an example value for each fact that the version requires and for each fact that only the baseline version reads. If the simulation will name its baseline, pass the same ID as baselinePolicyVersionId. Without it, the template uses the baseline that LexQ picks for a simulation that names none.',
      inputSchema: toolInput({
        groupId: z.string().uuid().describe('Policy group ID'),
        versionId: z.string().uuid().describe('Version ID'),
        baselinePolicyVersionId: z
          .string()
          .uuid()
          .optional()
          .describe(
            'Baseline version ID that the simulation will name (options.baselinePolicyVersionId of lexq_simulation_start)',
          ),
        format: z.enum(EXPORT_FORMATS).default('csv').describe('Template format'),
      }),
    },
    async ({ groupId, versionId, baselinePolicyVersionId, format }) => {
      const params: Record<string, string> = { format };
      if (baselinePolicyVersionId) params.baselinePolicyVersionId = baselinePolicyVersionId;
      return callApi(
        'GET',
        apiPath`analytics/groups/${groupId}/versions/${versionId}/dataset-template`,
        { params },
      );
    },
  );
}
