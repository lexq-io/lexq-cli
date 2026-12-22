import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { CallApi } from './_shared';
import { READ_ONLY, ADDITIVE, DESTRUCTIVE, paginationParams, titled, toolInput } from './_shared';
import { MAX_DRAFT_VERSIONS_PER_GROUP, MAX_RULES_PER_VERSION } from '@/types/constants';
import { INSTANT } from '@/lib/dates';
import { apiPath } from '@/lib/api-path';

export function registerVersionTools(server: McpServer, callApi: CallApi): void {
  server.registerTool(
    'lexq_versions_list',
    {
      ...titled('List Policy Versions', READ_ONLY),
      description: 'List all versions of a policy group.',
      inputSchema: toolInput({
        groupId: z.string().uuid().describe('Policy group ID'),
        page: z.number().int().min(0).default(0).describe('Page number'),
        size: z.number().int().min(1).max(100).default(20).describe('Page size'),
      }),
    },
    async ({ groupId, page, size }) =>
      callApi('GET', apiPath`policy-groups/${groupId}/versions`, {
        params: paginationParams(page, size),
      }),
  );

  server.registerTool(
    'lexq_versions_get',
    {
      ...titled('Get Policy Version', READ_ONLY),
      description: 'Get a single version by ID, including its rules and fact requirements.',
      inputSchema: toolInput({
        groupId: z.string().uuid().describe('Policy group ID'),
        versionId: z.string().uuid().describe('Version ID'),
      }),
    },
    async ({ groupId, versionId }) =>
      callApi('GET', apiPath`policy-groups/${groupId}/versions/${versionId}`),
  );

  server.registerTool(
    'lexq_versions_create',
    {
      ...titled('Create Policy Version', ADDITIVE),
      description: `Create a new DRAFT version in a policy group. Optionally provide a commit message and effective date range. A group can hold at most ${MAX_DRAFT_VERSIONS_PER_GROUP} DRAFT versions at a time; published versions do not count. Publish or delete drafts to make room.`,
      inputSchema: toolInput({
        groupId: z.string().uuid().describe('Policy group ID'),
        commitMessage: z.string().optional().describe('Commit message describing this version'),
        effectiveFrom: z.string().optional().describe(`Effective start, ${INSTANT}`),
        effectiveTo: z.string().optional().describe(`Effective end, ${INSTANT}`),
      }),
    },
    async ({ groupId, ...body }) =>
      callApi('POST', apiPath`policy-groups/${groupId}/versions`, { body }),
  );

  server.registerTool(
    'lexq_versions_update',
    {
      ...titled('Update Policy Version', DESTRUCTIVE),
      description:
        'Update a DRAFT version. Only DRAFT versions can be modified. Omitted fields keep their current values. To remove an end of the effective window, set clearEffectiveFrom or clearEffectiveTo to true instead of sending a value.',
      inputSchema: toolInput({
        groupId: z.string().uuid().describe('Policy group ID'),
        versionId: z.string().uuid().describe('Version ID'),
        commitMessage: z.string().optional().describe('New commit message'),
        effectiveFrom: z
          .string()
          .optional()
          .describe(`Effective start, ${INSTANT} Omit it to keep the current start.`),
        effectiveTo: z
          .string()
          .optional()
          .describe(`Effective end, ${INSTANT} Omit it to keep the current end.`),
        clearEffectiveFrom: z
          .boolean()
          .optional()
          .describe(
            'Set to true to remove the effective start. Do not send effectiveFrom with it.',
          ),
        clearEffectiveTo: z
          .boolean()
          .optional()
          .describe('Set to true to remove the effective end. Do not send effectiveTo with it.'),
      }),
    },
    async ({ groupId, versionId, ...body }) =>
      callApi('PUT', apiPath`policy-groups/${groupId}/versions/${versionId}`, { body }),
  );

  server.registerTool(
    'lexq_versions_delete',
    {
      ...titled('Delete Policy Version', DESTRUCTIVE),
      description:
        'Delete a DRAFT, ACTIVE, or EXPIRED version. A version that is live, in an A/B test (P-017), or targeted by a pending scheduled deployment (P-043) cannot be deleted. Deleting a DRAFT removes it. Deleting a published (ACTIVE or EXPIRED) version keeps it as ARCHIVED instead: it no longer appears in lexq_versions_list and cannot be deployed, executed, simulated, replayed, cloned, or used in a dry run (P-008). lexq_versions_get still returns it by ID, and deleting it again does nothing.',
      inputSchema: toolInput({
        groupId: z.string().uuid().describe('Policy group ID'),
        versionId: z.string().uuid().describe('Version ID'),
      }),
    },
    async ({ groupId, versionId }) =>
      callApi('DELETE', apiPath`policy-groups/${groupId}/versions/${versionId}`),
  );

  server.registerTool(
    'lexq_versions_clone',
    {
      ...titled('Clone Policy Version', ADDITIVE),
      description: `Clone an existing version to create a new DRAFT. Useful when the source version is already published. The new DRAFT counts toward the limit of ${MAX_DRAFT_VERSIONS_PER_GROUP} DRAFT versions per group, and a source with more than ${MAX_RULES_PER_VERSION} rules cannot be cloned.`,
      inputSchema: toolInput({
        groupId: z.string().uuid().describe('Policy group ID'),
        versionId: z.string().uuid().describe('Source version ID to clone'),
      }),
    },
    async ({ groupId, versionId }) => {
      return callApi('POST', apiPath`policy-groups/${groupId}/versions/${versionId}/clone`, {
        body: {},
      });
    },
  );
}
