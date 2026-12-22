#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════
// LexQ CLI — Webhook Secret Test
// ═══════════════════════════════════════════════════════════════
//
// registerAllTools takes omitWebhookSecret for a server that should not take a signing secret.
// With it, lexq_webhook_subscriptions_save lists no `secret` input, and a call that carries one
// anyway is refused before it reaches the API. Without the option, every tool is as
// `lexq serve --mcp` serves it.
//
// Each server gets its tools from registerAllTools and talks to the client over an in-memory
// transport. Its callApi records the requests it is given instead of sending them, so a refused
// call is one that recorded nothing.
//
// Usage:
//   pnpm build && node tests/webhook-secret.mjs
// ═══════════════════════════════════════════════════════════════

import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { McpServer, InMemoryTransport } from '@modelcontextprotocol/server';
import { Client } from '@modelcontextprotocol/client';

const TOOLS = fileURLToPath(new URL('../dist/mcp/register.js', import.meta.url));

const GREEN = '\x1b[0;32m';
const RED = '\x1b[0;31m';
const NC = '\x1b[0m';

let pass = 0;
let fail = 0;

function check(name, ok, detail) {
  if (ok) {
    pass += 1;
    console.log(`  ${GREEN}PASS${NC} ${name}`);
  } else {
    fail += 1;
    console.log(`  ${RED}FAIL${NC} ${name}`);
    if (detail) console.log(`       ${RED}→ ${detail}${NC}`);
  }
}

if (!existsSync(TOOLS)) {
  console.error(`\n  ${RED}dist/ is missing — run pnpm build first${NC}\n`);
  process.exit(1);
}

const { registerAllTools } = await import(TOOLS);

const SAVE = 'lexq_webhook_subscriptions_save';
/** Found in a refusal, it would mean the refusal repeats the secret it was sent. */
const SECRET = 'whsec-test-5d1f';
const SUBSCRIPTION_ID = '00000000-0000-4000-8000-000000000001';
const ARGS = {
  name: 'Deploy notifications',
  webhookUrl: 'https://hooks.example.com/lexq',
  subscribedEvents: ['DEPLOYED'],
};
/**
 * What the tool sends for ARGS. It adds nothing: a payloadFormat it added to an update would
 * replace the saved one.
 */
const SENT = ARGS;

/** Sorts object keys, so two schemas compare by content and not by key order. */
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, canonical(value[key])]),
  );
}

const same = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

async function listAll(client) {
  const listed = [];
  let cursor;
  do {
    const page = await client.listTools(cursor ? { cursor } : {});
    listed.push(...page.tools);
    cursor = page.nextCursor;
  } while (cursor);
  return listed;
}

/** registerAllTools with `options`, or with no third argument when `options` is undefined. */
async function start(options) {
  const requests = [];
  const callApi = async (method, path, opts) => {
    requests.push({ method, path, body: opts?.body });
    return { content: [{ type: 'text', text: '{}' }] };
  };
  const server = new McpServer({ name: 'webhook-secret-test', version: '0.0.0' });
  if (options === undefined) registerAllTools(server, callApi);
  else registerAllTools(server, callApi, options);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'webhook-secret-test', version: '0.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  const tools = await listAll(client);

  /** Calls the save tool and returns its result with the requests that call recorded. */
  async function save(args) {
    requests.length = 0;
    const result = await client.callTool({ name: SAVE, arguments: args });
    const text = (result.content ?? []).map((block) => block.text).join('\n');
    return { isError: result.isError === true, text, requests: [...requests] };
  }

  return { tools, save, close: () => client.close() };
}

const show = (value) => JSON.stringify(value).slice(0, 400);

// ── Default ──

console.log('\n  Without the option\n');

const plain = await start(undefined);
const plainSave = plain.tools.find((tool) => tool.name === SAVE);

check('save lists `secret`', plainSave?.inputSchema?.properties?.secret !== undefined);

{
  const got = await plain.save({ ...ARGS, secret: SECRET });
  check(
    'a secret goes to the API with the rest',
    !got.isError && same(got.requests, [{ method: 'POST', path: 'webhook-subscriptions', body: { ...SENT, secret: SECRET } }]),
    show(got),
  );
}

{
  const got = await plain.save({ ...ARGS, id: SUBSCRIPTION_ID });
  check(
    'an update sends no payloadFormat and no isActive when the call has neither',
    !got.isError &&
      same(got.requests, [
        { method: 'POST', path: 'webhook-subscriptions', body: { ...ARGS, id: SUBSCRIPTION_ID } },
      ]),
    show(got),
  );
}

{
  const args = { ...ARGS, id: SUBSCRIPTION_ID, payloadFormat: 'SLACK', isActive: false };
  const got = await plain.save(args);
  check(
    'an update sends the payloadFormat and isActive that the call has',
    !got.isError &&
      same(got.requests, [{ method: 'POST', path: 'webhook-subscriptions', body: args }]),
    show(got),
  );
}

{
  const got = await plain.save({ ...ARGS, color: 'blue' });
  check(
    'an argument the tool does not list is dropped, and the rest is saved',
    !got.isError && same(got.requests, [{ method: 'POST', path: 'webhook-subscriptions', body: SENT }]),
    show(got),
  );
}

{
  const off = await start({ omitWebhookSecret: false });
  check('omitWebhookSecret: false lists every tool as the default does', same(off.tools, plain.tools));
  await off.close();
}

// ── omitWebhookSecret ──

console.log('\n  With omitWebhookSecret\n');

const omitted = await start({ omitWebhookSecret: true });
const save = omitted.tools.find((tool) => tool.name === SAVE);
const { secret: _secret, ...plainProperties } = plainSave.inputSchema.properties;

check('save lists no `secret`', save !== undefined && !('secret' in save.inputSchema.properties));
check(
  'save is otherwise the tool the default lists, and accepts no other argument',
  same(save, {
    ...plainSave,
    inputSchema: { ...plainSave.inputSchema, properties: plainProperties, additionalProperties: false },
  }),
  show(save),
);
check(
  'every other tool is as the default lists it',
  same(
    omitted.tools.filter((tool) => tool.name !== SAVE),
    plain.tools.filter((tool) => tool.name !== SAVE),
  ),
);

for (const [label, args] of [
  ['a secret', { ...ARGS, secret: SECRET }],
  ['a secret on an update', { ...ARGS, id: SUBSCRIPTION_ID, secret: SECRET }],
  ['an empty secret', { ...ARGS, secret: '' }],
  ['a null secret', { ...ARGS, secret: null }],
]) {
  const got = await omitted.save(args);
  check(`${label} is refused, and nothing reaches the API`, got.isError && got.requests.length === 0, show(got));
}

{
  const got = await omitted.save({ ...ARGS, secret: SECRET });
  check(
    'the refusal names the CLI, the local server and the API',
    ['`lexq webhook-subscriptions save`', '`lexq serve --mcp`', 'the LexQ API'].every((place) =>
      got.text.includes(place),
    ),
    got.text,
  );
  check('the refusal does not repeat the secret', !got.text.includes(SECRET), got.text);
}

{
  const got = await omitted.save({ ...ARGS, color: 'blue' });
  check(
    'an argument the tool does not list is refused by name, and nothing reaches the API',
    got.isError && got.text.includes('"color"') && got.requests.length === 0,
    show(got),
  );
}

{
  const got = await omitted.save(ARGS);
  check(
    'a create without a secret is saved as before',
    !got.isError && same(got.requests, [{ method: 'POST', path: 'webhook-subscriptions', body: SENT }]),
    show(got),
  );
}

{
  const got = await omitted.save({ ...ARGS, id: SUBSCRIPTION_ID });
  check(
    'an update without a secret sends no `secret` key',
    !got.isError &&
      same(got.requests, [
        { method: 'POST', path: 'webhook-subscriptions', body: { ...SENT, id: SUBSCRIPTION_ID } },
      ]),
    show(got),
  );
}

await omitted.close();
await plain.close();

console.log(`\n  ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
