import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { CallApi } from './_shared';
import { READ_ONLY, DESTRUCTIVE, paginationParams, titled, toolInput } from './_shared';
import { PlatformEventType, WebhookPayloadFormat } from '@/types/enums';
import { withNotes } from '@/lib/enum-notes';
import { apiPath } from '@/lib/api-path';

const FORMAT_NOTES = {
  GENERIC: 'full JSON',
  SLACK: '{"text": "..."}',
} satisfies Record<WebhookPayloadFormat, string>;

/**
 * What lexq_webhook_subscriptions_save answers when it lists no `secret` input and a call
 * carries one anyway.
 */
const SECRET_REFUSED =
  'This server does not take a signing secret, so nothing was saved. Without `secret`, deliveries to a new subscription are unsigned, and an update keeps whatever secret the subscription already has. To set a secret, use the LexQ CLI (`lexq webhook-subscriptions save`), the local MCP server (`lexq serve --mcp`), or the LexQ API.';

/** `omitSecret` is RegisterOptions.omitWebhookSecret. */
export function registerWebhookSubscriptionTools(
  server: McpServer,
  callApi: CallApi,
  options: { omitSecret?: boolean } = {},
): void {
  server.registerTool(
    'lexq_webhook_subscriptions_list',
    {
      ...titled('List Webhook Subscriptions', READ_ONLY),
      description:
        'List platform event webhook subscriptions. These receive deployment lifecycle notifications: publish, deploy, rollback, and undeploy, plus a deployment being scheduled or a schedule being canceled.',
      inputSchema: toolInput({
        page: z.number().int().min(0).default(0).describe('Page number'),
        size: z.number().int().min(1).max(100).default(20).describe('Page size'),
      }),
    },
    async ({ page, size }) => {
      const params = paginationParams(page, size);
      return callApi('GET', 'webhook-subscriptions', { params });
    },
  );

  server.registerTool(
    'lexq_webhook_subscriptions_get',
    {
      ...titled('Get Webhook Subscription', READ_ONLY),
      description: 'Get webhook subscription detail by ID.',
      inputSchema: toolInput({
        id: z.string().uuid().describe('Webhook subscription ID'),
      }),
    },
    async ({ id }) => callApi('GET', apiPath`webhook-subscriptions/${id}`),
  );

  const saveSchema = z.object({
    id: z
      .string()
      .uuid()
      .optional()
      .describe('Subscription ID (omit to create, provide to update)'),
    name: z.string().min(1).describe('Subscription name (unique per tenant)'),
    webhookUrl: z.string().url().describe('Webhook endpoint URL'),
    subscribedEvents: z.array(z.enum(PlatformEventType)).min(1).describe('Events to subscribe to'),
    payloadFormat: z
      .enum(WebhookPayloadFormat)
      .optional()
      .describe(
        'Payload format. When omitted, a new subscription uses GENERIC and an update keeps the current format.',
      ),
    secret: z
      .string()
      .optional()
      .describe('HMAC-SHA256 signing secret. When omitted, an update keeps the current secret.'),
    isActive: z
      .boolean()
      .optional()
      .describe(
        'Whether the subscription is active. A new subscription is always active. An update that omits this turns the subscription on, so send false to keep an inactive subscription inactive.',
      ),
  });

  /* With the secret left out, a call that sends one anyway is refused, like a call with any other
     argument the tool does not list. SECRET_REFUSED also says where a secret can be set. */
  const inputSchema = options.omitSecret
    ? toolInput(saveSchema.omit({ secret: true }).shape, {
        error: (issue) =>
          issue.code === 'unrecognized_keys' && issue.keys.includes('secret')
            ? SECRET_REFUSED
            : undefined,
      })
    : toolInput(saveSchema.shape);

  server.registerTool(
    'lexq_webhook_subscriptions_save',
    {
      ...titled('Save Webhook Subscription', { ...DESTRUCTIVE, openWorldHint: true }),
      description: `Create or update a webhook subscription. Omit id to create, provide id to update. Events: ${PlatformEventType.join(', ')}. Formats: ${withNotes(FORMAT_NOTES).join(', ')}.`,
      inputSchema,
    },
    async ({ ...body }) => callApi('POST', 'webhook-subscriptions', { body }),
  );

  server.registerTool(
    'lexq_webhook_subscriptions_delete',
    {
      ...titled('Delete Webhook Subscription', DESTRUCTIVE),
      description: 'Delete a webhook subscription by ID.',
      inputSchema: toolInput({
        id: z.string().uuid().describe('Webhook subscription ID'),
      }),
    },
    async ({ id }) => callApi('DELETE', apiPath`webhook-subscriptions/${id}`),
  );

  server.registerTool(
    'lexq_webhook_subscriptions_test',
    {
      ...titled('Test Webhook Subscription', { ...DESTRUCTIVE, openWorldHint: true }),
      description:
        'Send a test event to verify webhook connectivity. Returns the HTTP status code and success/failure message.',
      inputSchema: toolInput({
        id: z.string().uuid().describe('Webhook subscription ID'),
      }),
    },
    async ({ id }) => callApi('POST', apiPath`webhook-subscriptions/${id}/test`),
  );
}
