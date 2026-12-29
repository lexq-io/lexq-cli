import type { McpServer } from '@modelcontextprotocol/server';
import dedent from 'dedent';
import { z } from 'zod';
import type { CallApi } from './_shared';
import { READ_ONLY, DESTRUCTIVE, paginationParams, titled, toolInput } from './_shared';
import { MAX_SNAPSHOT_BYTES } from '@/types/constants';
import { DeploymentScheduleStatus, DeploymentType, ScheduleFailureReason } from '@/types/enums';
import { END_DAY, START_DAY } from '@/lib/dates';
import {
  GATE_CONSOLE_NOTE,
  GATE_COUNTING_NOTE,
  GATE_FIELD_NOTES,
  GATE_NOTE,
  GATE_REJECTION_NOTE,
  GATE_SCHEDULE_NOTE,
} from '@/lib/deploy-gate';
import { apiPath } from '@/lib/api-path';

export function registerDeployTools(server: McpServer, callApi: CallApi): void {
  server.registerTool(
    'lexq_deploy_publish',
    {
      ...titled('Publish Version', DESTRUCTIVE),
      description: `Publish a DRAFT version (DRAFT → ACTIVE). Locks the version from further edits. Must have at least one enabled rule. Undefined facts that rules only read do not block publishing; call lexq_facts_unregistered first to review them. Publishing fails if an action's targetVar is not a registered fact (ACT-032), if a MUTATE_FACT uses a registered fact that is not a NUMBER fact (ACT-035), if a SET_FACT value does not match the data type of its targetVar (ACT-036), if a value in a rule is over a value limit (P-064), or if the version's rules exceed ${MAX_SNAPSHOT_BYTES / 1024} KB (P-053). Publishing also fails if the version's effective end has already passed (P-058); move the end into the future with lexq_versions_update first.`,
      inputSchema: toolInput({
        groupId: z.string().uuid().describe('Policy group ID'),
        versionId: z.string().uuid().describe('Version ID to publish'),
        memo: z.string().min(1).describe('Publish memo (required)'),
      }),
    },
    async ({ groupId, versionId, memo }) =>
      callApi('POST', apiPath`policy-groups/${groupId}/versions/${versionId}/publish`, {
        body: { memo },
      }),
  );

  server.registerTool(
    'lexq_deploy_live',
    {
      ...titled('Deploy to Live', DESTRUCTIVE),
      description: `Deploy an ACTIVE (published) version to live traffic. Takes effect immediately. Versions whose effective start date has not arrived are rejected (P-037) — use lexq_deploy_schedule for those. Versions whose effective end has passed are rejected (P-058). ${GATE_REJECTION_NOTE} lexq_deploy_gate shows what is missing. Undefined facts do not block deployment; use lexq_facts_unregistered to review what the version references but has not defined.`,
      inputSchema: toolInput({
        groupId: z.string().uuid().describe('Policy group ID'),
        versionId: z.string().uuid().describe('Version ID to deploy'),
        memo: z.string().min(1).describe('Deployment memo (required)'),
      }),
    },
    async ({ groupId, versionId, memo }) =>
      callApi('POST', apiPath`policy-groups/${groupId}/deploy`, {
        body: { versionId, memo },
      }),
  );

  server.registerTool(
    'lexq_deploy_rollback',
    {
      ...titled('Rollback Deployment', DESTRUCTIVE),
      description: dedent`
        Roll the group back to the version that was live before the current one. Call lexq_groups_get first: currentVersionName is live now, previousVersionName is what a rollback restores, and a rollback is rejected while canRollback is false. A rollback needs a previous version that is still ACTIVE and whose effective end has not passed (P-058).

        Pass the currentVersionId and currentDeploymentId from that call as expectedCurrentVersionId and expectedCurrentDeploymentId. If anyone deployed, rolled back or undeployed in between, the rollback is rejected with 409 and nothing changes: P-062 if another version or no version is live, P-063 if the same version is live but from a newer deployment. Read the group again and check with the user before retrying.
      `,
      inputSchema: toolInput({
        groupId: z.string().uuid().describe('Policy group ID'),
        expectedCurrentVersionId: z
          .string()
          .uuid()
          .describe('currentVersionId from your last read of the group'),
        expectedCurrentDeploymentId: z
          .string()
          .uuid()
          .describe('currentDeploymentId from your last read of the group'),
        memo: z.string().min(1).describe('Rollback reason (required)'),
      }),
    },
    async ({ groupId, expectedCurrentVersionId, expectedCurrentDeploymentId, memo }) =>
      callApi('POST', apiPath`policy-groups/${groupId}/rollback`, {
        body: { memo, expectedCurrentVersionId, expectedCurrentDeploymentId },
      }),
  );

  server.registerTool(
    'lexq_deploy_undeploy',
    {
      ...titled('Undeploy', DESTRUCTIVE),
      description:
        'Remove the live version from traffic. The version stays ACTIVE but no longer serves requests.',
      inputSchema: toolInput({
        groupId: z.string().uuid().describe('Policy group ID'),
        memo: z.string().min(1).describe('Undeploy reason (required)'),
      }),
    },
    async ({ groupId, memo }) =>
      callApi('POST', apiPath`policy-groups/${groupId}/undeploy`, {
        body: { memo },
      }),
  );

  server.registerTool(
    'lexq_deploy_schedule',
    {
      ...titled('Schedule Deployment', DESTRUCTIVE),
      description: `Schedule an ACTIVE version with a future effective start date to auto-deploy at that time (Scheduled Deployment). The time is the version's effectiveFrom, set on the DRAFT before publishing; this call takes no time of its own. One pending schedule per group; manual deploy/rollback/undeploy, starting an A/B test, or archiving the group cancels it. A scheduled deployment uses exactly the rules that were scheduled; if they do not match when it runs, it fails with HASH_MISMATCH and nothing is deployed. ${GATE_REJECTION_NOTE} lexq_deploy_gate shows what is missing. ${GATE_SCHEDULE_NOTE}`,
      inputSchema: toolInput({
        groupId: z.string().uuid().describe('Policy group ID'),
        versionId: z
          .string()
          .uuid()
          .describe('ACTIVE version ID with a future effective start date'),
        memo: z.string().min(1).describe('Schedule memo (required)'),
      }),
    },
    async ({ groupId, versionId, memo }) =>
      callApi('POST', apiPath`policy-groups/${groupId}/schedule`, {
        body: { versionId, memo },
      }),
  );

  server.registerTool(
    'lexq_deploy_unschedule',
    {
      ...titled('Cancel Scheduled Deployment', DESTRUCTIVE),
      description:
        'Cancel the pending scheduled deployment for a group. The version itself is not affected. Fails with P-039 if no pending schedule exists.',
      inputSchema: toolInput({
        groupId: z.string().uuid().describe('Policy group ID'),
      }),
    },
    async ({ groupId }) => callApi('DELETE', apiPath`policy-groups/${groupId}/schedule`),
  );

  server.registerTool(
    'lexq_deploy_schedules',
    {
      ...titled('List Scheduled Deployments', READ_ONLY),
      description: `List scheduled deployments across all groups (all statuses: ${DeploymentScheduleStatus.join(', ')}), newest first. FAILED carries failedReason (${ScheduleFailureReason.join(', ')}) and failureDetail, which says why. If the deploy gate stopped the deployment, missingGateChecks lists what the version lacked. LexQ does not retry a failed schedule.`,
      inputSchema: toolInput({
        page: z.number().int().min(0).default(0).describe('Page number'),
        size: z.number().int().min(1).max(100).default(20).describe('Page size'),
      }),
    },
    async ({ page, size }) =>
      callApi('GET', 'policy-groups/schedules', { params: paginationParams(page, size) }),
  );

  server.registerTool(
    'lexq_deploy_history',
    {
      ...titled('Deployment History', READ_ONLY),
      description: 'List deployment history across all groups.',
      inputSchema: toolInput({
        page: z.number().int().min(0).default(0).describe('Page number'),
        size: z.number().int().min(1).max(100).default(20).describe('Page size'),
        groupId: z.string().uuid().optional().describe('Filter by group ID'),
        types: z
          .string()
          .optional()
          .describe(`Filter by deployment types (comma-separated: ${DeploymentType.join(',')})`),
        startDate: z.string().optional().describe(START_DAY),
        endDate: z.string().optional().describe(END_DAY),
      }),
    },
    async ({ page, size, groupId, types, startDate, endDate }) => {
      const params: Record<string, string> = paginationParams(page, size);
      if (groupId) params.groupId = groupId;
      if (types) params.types = types;
      if (startDate) params.startDate = startDate;
      if (endDate) params.endDate = endDate;
      return callApi('GET', 'deployments', { params });
    },
  );

  server.registerTool(
    'lexq_deploy_detail',
    {
      ...titled('Deployment Detail', READ_ONLY),
      description:
        'Get detailed info about a specific deployment including snapshot hash and integrity check.',
      inputSchema: toolInput({
        deploymentId: z.string().uuid().describe('Deployment ID'),
      }),
    },
    async ({ deploymentId }) => callApi('GET', apiPath`deployments/${deploymentId}`),
  );

  server.registerTool(
    'lexq_deploy_overview',
    {
      ...titled('Deployment Overview', READ_ONLY),
      description:
        'Show current deployment status of all groups — which version is live, last deployment type, and deployer. Each group also carries currentDeploymentId, previousVersionName (the version a rollback restores) and canRollback, as in lexq_groups_get.',
      inputSchema: z.object({}),
    },
    async () => callApi('GET', 'deployments/overview'),
  );

  server.registerTool(
    'lexq_deploy_deployable',
    {
      ...titled('List Deployable Versions', READ_ONLY),
      description:
        'List the ACTIVE (published) versions of a group. Use this to find which versions are available before calling deploy live. A version that the deploy gate would reject is listed too; lexq_deploy_gate shows what it lacks.',
      inputSchema: toolInput({
        groupId: z.string().uuid().describe('Policy group ID'),
      }),
    },
    async ({ groupId }) =>
      callApi('GET', apiPath`deployments/groups/${groupId}/deployable-versions`),
  );

  server.registerTool(
    'lexq_deploy_gate',
    {
      ...titled('Deploy Gate Status', READ_ONLY),
      description: dedent`
        Show what a version still needs to pass the organization's deploy gate. ${GATE_NOTE}
        - enabled: ${GATE_FIELD_NOTES.enabled}
        - snapshotHash: ${GATE_FIELD_NOTES.snapshotHash}
        - missing: ${GATE_FIELD_NOTES.missing}
        - unresolvedVerificationId: ${GATE_FIELD_NOTES.unresolvedVerificationId}

        ${GATE_COUNTING_NOTE} ${GATE_CONSOLE_NOTE}
      `,
      inputSchema: toolInput({
        groupId: z.string().uuid().describe('Policy group ID'),
        versionId: z.string().uuid().describe('Version ID to check'),
      }),
    },
    async ({ groupId, versionId }) =>
      callApi('GET', apiPath`policy-groups/${groupId}/versions/${versionId}/deploy-gate`),
  );

  server.registerTool(
    'lexq_deploy_diff',
    {
      ...titled('Deployment Diff', READ_ONLY),
      description:
        'Compare rule snapshots between two versions. Shows added, removed, and modified rules. Useful for reviewing changes before deploying a new version.',
      inputSchema: toolInput({
        baseVersionId: z.string().uuid().describe('Base version ID (typically the current live)'),
        targetVersionId: z
          .string()
          .uuid()
          .describe('Target version ID (the one you want to deploy)'),
      }),
    },
    async ({ baseVersionId, targetVersionId }) =>
      callApi('GET', 'deployments/diff', {
        params: { baseVersionId, targetVersionId },
      }),
  );
}
