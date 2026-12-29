import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { CallApi } from './_shared';
import { READ_ONLY, ADDITIVE, DESTRUCTIVE, titled, toolInput } from './_shared';
import {
  ConflictResolutionMode,
  ConflictResolutionStrategy,
  PolicyGroupStatus,
} from '@/types/enums';
import {
  MAX_GROUPS_PER_TENANT,
  MAX_TRAFFIC_RATE,
  MIN_TRAFFIC_RATE,
  PURGE_AFTER_DAYS,
} from '@/types/constants';
import { apiPath } from '@/lib/api-path';
import { GATE_REJECTION_NOTE } from '@/lib/deploy-gate';

export function registerGroupTools(server: McpServer, callApi: CallApi): void {
  // ── CRUD ──

  server.registerTool(
    'lexq_groups_list',
    {
      ...titled('List Policy Groups', READ_ONLY),
      description:
        'List policy groups (tenant-wide, priority ASC). Deleted groups are not included.',
      inputSchema: z.object({}),
    },
    async () => callApi('GET', 'policy-groups'),
  );

  server.registerTool(
    'lexq_groups_get',
    {
      ...titled('Get Policy Group', READ_ONLY),
      description:
        'Get a single policy group by ID. Its currentVersionId and currentDeploymentId are what lexq_deploy_rollback expects, and previousVersionName is the version a rollback restores.',
      inputSchema: toolInput({
        groupId: z.string().uuid().describe('Policy group ID'),
      }),
    },
    async ({ groupId }) => callApi('GET', apiPath`policy-groups/${groupId}`),
  );

  server.registerTool(
    'lexq_groups_create',
    {
      ...titled('Create Policy Group', ADDITIVE),
      description: `Create a new policy group. Requires name. Priority is auto-assigned (appended last, tenant-wide); use lexq_groups_reorder to change order. Optionally set conflict resolution, activation group, and description. Policy groups that share an activationGroup form a cluster and must share the same activationMode / activationStrategy / executionLimit; executionLimit is how many of those groups run, not how many rules. A tenant can have at most ${MAX_GROUPS_PER_TENANT} groups that are not ARCHIVED; archive groups you no longer use to free a slot.`,
      inputSchema: toolInput({
        name: z.string().describe('Group name (unique among non-ARCHIVED)'),
        description: z.string().optional().describe('Group description'),
        activationMode: z
          .enum(ConflictResolutionMode)
          .optional()
          .describe(
            'Conflict resolution mode. Defaults to EXCLUSIVE with an activationGroup, and is always NONE without one. A group with an activationGroup and mode NONE is rejected (P-066).',
          ),
        activationStrategy: z
          .enum(ConflictResolutionStrategy)
          .optional()
          .describe('Ranking used to pick the winning groups when mode is EXCLUSIVE or MAX_N'),
        executionLimit: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe(
            'How many policy groups sharing this activationGroup may run when mode is MAX_N; 2 when omitted. Counts groups, not rules: every matching rule of a winning group runs, unless it loses in a mutex group.',
          ),
        activationGroup: z
          .string()
          .optional()
          .describe(
            'Activation group (Execution Group) cluster key. Policy groups sharing this key compete, and group priority picks the winners.',
          ),
      }),
    },
    async (args) => {
      const body: Record<string, unknown> = {
        name: args.name,
      };
      if (args.description !== undefined) body.description = args.description;
      if (args.activationMode !== undefined) body.activationMode = args.activationMode;
      if (args.activationStrategy !== undefined) body.activationStrategy = args.activationStrategy;
      if (args.executionLimit !== undefined) body.executionLimit = args.executionLimit;
      if (args.activationGroup !== undefined) body.activationGroup = args.activationGroup;
      return callApi('POST', 'policy-groups', { body });
    },
  );

  server.registerTool(
    'lexq_groups_update',
    {
      ...titled('Update Policy Group', DESTRUCTIVE),
      description:
        'Update a policy group. Only provided fields are updated; omitted fields remain unchanged, except that activationMode becomes EXCLUSIVE when the request adds an activationGroup to a group without one and sends no activationMode. A deleted group cannot be updated (409 P-059).',
      inputSchema: toolInput({
        groupId: z.string().uuid().describe('Policy group ID'),
        name: z.string().optional().describe('New name'),
        description: z.string().optional().describe('New description'),
        status: z
          .enum(PolicyGroupStatus)
          .extract(['ACTIVE', 'DISABLED'])
          .optional()
          .describe(
            'DISABLED stops production execution of this group: execution calls return 403 (P-009), and a composite call that includes the group is rejected in full. The deployed version and any A/B test are kept, and dry run, Impact Simulation, and Decision Replay keep working, so a fix can be verified before setting ACTIVE again. To go back to the previous version, use lexq_deploy_rollback. To take the version out of production, use lexq_deploy_undeploy.',
          ),
        activationGroup: z
          .string()
          .optional()
          .describe(
            'Activation group (Execution Group) cluster key. Policy groups sharing this key compete, and group priority picks the winners.',
          ),
        activationMode: z
          .enum(ConflictResolutionMode)
          .optional()
          .describe(
            'Conflict resolution mode. Changing an existing activationGroup to another key keeps the saved mode. A request that changes activationGroup or activationMode and leaves the group with an activationGroup and mode NONE fails with P-066.',
          ),
        activationStrategy: z
          .enum(ConflictResolutionStrategy)
          .optional()
          .describe('Ranking used to pick the winning groups'),
        executionLimit: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe(
            'How many policy groups sharing this activationGroup may run. Counts groups, not rules.',
          ),
      }),
    },
    async ({ groupId, ...body }) => callApi('PUT', apiPath`policy-groups/${groupId}`, { body }),
  );

  server.registerTool(
    'lexq_groups_delete',
    {
      ...titled('Delete Policy Group', DESTRUCTIVE),
      description: `Delete (archive) a policy group. A deployed group cannot be deleted (P-020); undeploy it first with lexq_deploy_undeploy, which also ends a running A/B test. This cannot be undone. The group no longer appears in lexq_groups_list and its name can be reused right away. Calls that change it (settings, versions, rules, starting an A/B test, publish, deploy, rollback, scheduling a deployment) return 409 P-059. If it was ever executed, deployed, or replayed, it is kept for audit; otherwise it is permanently deleted after ${PURGE_AFTER_DAYS} days.`,
      inputSchema: toolInput({
        groupId: z.string().uuid().describe('Policy group ID'),
      }),
    },
    async ({ groupId }) => callApi('DELETE', apiPath`policy-groups/${groupId}`),
  );

  server.registerTool(
    'lexq_groups_reorder',
    {
      ...titled('Reorder Policy Groups', DESTRUCTIVE),
      description:
        'Reorder policy groups by priority. Priority is tenant-wide and flat (1...N continuous); array index 0 = priority 1 (highest precedence). activationGroup is not affected — this only changes priority.',
      inputSchema: toolInput({
        groupIds: z
          .array(z.string().uuid())
          .describe('Group IDs in desired priority order (index 0 = priority 1)'),
      }),
    },
    async ({ groupIds }) => {
      const groups = groupIds.map((groupId: string, index: number) => ({
        groupId,
        priority: index + 1,
      }));
      return callApi('PATCH', 'policy-groups/reorder', { body: { groups } });
    },
  );

  // ── A/B Test ──

  server.registerTool(
    'lexq_ab_test_start',
    {
      ...titled('Start A/B Test', DESTRUCTIVE),
      description:
        'Start an A/B test on a policy group. Requires a challenger version ID and traffic rate. ' +
        'The challenger must be a published version of the same group; a version from another ' +
        'group is rejected with P-016. ' +
        'The split is computed from contexts.trafficKey on each execution request; requests that ' +
        'omit it never reach the challenger and the test stays at 0%. ' +
        'An execution request that still sends a field under the old name "context" (now ' +
        '"contexts") is rejected with C-001 (400), even when its value is empty or null. ' +
        "Starting cancels the group's pending scheduled deployment. Starting while a test is " +
        'already running replaces its challenger and traffic rate. ' +
        `${GATE_REJECTION_NOTE} lexq_deploy_gate shows what is missing.`,
      inputSchema: toolInput({
        groupId: z.string().uuid().describe('Policy group ID'),
        testVersionId: z
          .string()
          .uuid()
          .describe('Challenger version ID. Must be a published version of this group'),
        trafficRate: z
          .number()
          .int()
          .min(MIN_TRAFFIC_RATE)
          .max(MAX_TRAFFIC_RATE)
          .describe(
            `Traffic percentage routed to challenger (${MIN_TRAFFIC_RATE}-${MAX_TRAFFIC_RATE})`,
          ),
      }),
    },
    async ({ groupId, ...body }) =>
      callApi('POST', apiPath`policy-groups/${groupId}/ab-test`, { body }),
  );

  server.registerTool(
    'lexq_ab_test_stop',
    {
      ...titled('Stop A/B Test', DESTRUCTIVE),
      description:
        'Stop a running A/B test. All traffic is restored to the control (current) version.',
      inputSchema: toolInput({
        groupId: z.string().uuid().describe('Policy group ID'),
      }),
    },
    async ({ groupId }) => callApi('DELETE', apiPath`policy-groups/${groupId}/ab-test`),
  );

  server.registerTool(
    'lexq_ab_test_adjust',
    {
      ...titled('Adjust A/B Test', DESTRUCTIVE),
      description: 'Adjust traffic rate of a running A/B test.',
      inputSchema: toolInput({
        groupId: z.string().uuid().describe('Policy group ID'),
        trafficRate: z
          .number()
          .int()
          .min(MIN_TRAFFIC_RATE)
          .max(MAX_TRAFFIC_RATE)
          .describe(
            `New traffic percentage for challenger (${MIN_TRAFFIC_RATE}-${MAX_TRAFFIC_RATE})`,
          ),
      }),
    },
    async ({ groupId, ...body }) =>
      callApi('PATCH', apiPath`policy-groups/${groupId}/ab-test/traffic-rate`, { body }),
  );
}
