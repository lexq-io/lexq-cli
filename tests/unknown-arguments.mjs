#!/usr/bin/env node
// ---------------------------------------------------------------
// LexQ CLI: Unknown Arguments Test
// ---------------------------------------------------------------
//
// An MCP tool refuses a call with an argument it does not list, and names the argument. The tools
// used to drop it and run: lexq_deploy_live called with `dryRun: true` deployed, and
// lexq_history_list called with `groupID` returned the history of every group.
//
// A field that `valueDomain` does not list is refused too. lexq_facts_update used to drop a
// misspelled `allowedValues` from it, and the {} that was left removed the value domain.
//
// There are two exceptions. `wait_for_previous`, which Gemini CLI adds to every tool, is dropped,
// and a tool that takes no arguments ignores what it is sent.
//
// The shared tools run on an in-memory server whose callApi records each request, so a refused
// call is one that recorded nothing. The last part calls every tool of `lexq serve --mcp` that
// takes arguments, and looks for an object in their inputs that takes any field.
//
// Usage:
//   pnpm build && node tests/unknown-arguments.mjs
// ---------------------------------------------------------------

import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer, InMemoryTransport } from '@modelcontextprotocol/server';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const CLI = fileURLToPath(new URL('../dist/index.js', import.meta.url));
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
    if (detail) console.log(`       ${RED}-> ${detail}${NC}`);
  }
}

if (!existsSync(CLI) || !existsSync(TOOLS)) {
  console.error(`\n  ${RED}dist/ is missing: run pnpm build first${NC}\n`);
  process.exit(1);
}

const { registerAllTools } = await import(TOOLS);

/** Requests the tools gave to callApi. call() empties it first. */
const requests = [];
const server = new McpServer({ name: 'unknown-arguments-test', version: '0.0.0' });
registerAllTools(server, async (method, path, opts) => {
  requests.push({ method, path, params: opts?.params, body: opts?.body });
  return { content: [{ type: 'text', text: '{}' }] };
});
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
const client = new Client({ name: 'unknown-arguments-test', version: '0.0.0' });
await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

async function call(name, args) {
  requests.length = 0;
  const result = await client.callTool({ name, arguments: args });
  return {
    isError: result.isError === true,
    text: result.content?.[0]?.text ?? '',
    requests: [...requests],
  };
}

const show = (value) => JSON.stringify(value).slice(0, 400);

// ── Shared tools ──

console.log('\n  Tools that take arguments\n');

const GROUP = '00000000-0000-4000-8000-000000000001';
const VERSION = '00000000-0000-4000-8000-000000000002';
const FACT = '00000000-0000-4000-8000-000000000003';

for (const [name, args, unlisted, value] of [
  ['lexq_deploy_live', { groupId: GROUP, versionId: VERSION, memo: 'release' }, 'dryRun', true],
  ['lexq_groups_delete', { groupId: GROUP }, 'dryRun', true],
  ['lexq_groups_update', { groupId: GROUP, name: 'renamed' }, 'isEnabled', false],
  ['lexq_history_list', {}, 'groupID', GROUP],
  [
    'lexq_replay_start',
    { candidateVersionId: VERSION, from: '2026-12-01', to: '2026-12-02' },
    'maxRecord',
    50,
  ],
  ['lexq_dry_run', { versionId: VERSION, facts: '{"age":20}' }, 'context', '{"channel":"web"}'],
]) {
  const refused = await call(name, { ...args, [unlisted]: value });
  check(
    `${name} refuses ${unlisted} by name, and nothing reaches the API`,
    refused.isError && refused.text.includes(`"${unlisted}"`) && refused.requests.length === 0,
    show(refused),
  );

  const listed = await call(name, args);
  const fromGemini = await call(name, { ...args, wait_for_previous: true });
  check(
    `${name} sends the same request with and without Gemini CLI's wait_for_previous`,
    !fromGemini.isError &&
      listed.requests.length === 1 &&
      show(fromGemini.requests) === show(listed.requests),
    show({ fromGemini, listed }),
  );
}

for (const [name, args] of [
  ['lexq_facts_create', { key: 'grade', name: 'Grade', type: 'STRING' }],
  ['lexq_facts_update', { factId: FACT }],
]) {
  const refused = await call(name, { ...args, valueDomain: { allowed_values: ['VIP'] } });
  check(
    `${name} refuses a field that valueDomain does not list, and nothing reaches the API`,
    refused.isError && refused.text.includes('"allowed_values"') && refused.requests.length === 0,
    show(refused),
  );
}

console.log('\n  Tools that take none\n');

{
  const got = await call('lexq_whoami', { random_string: 'x' });
  check('lexq_whoami ignores an argument', !got.isError && got.requests.length === 1, show(got));
}

await client.close();

// ── Every tool of the local server ──

console.log('\n  lexq serve --mcp\n');

const home = mkdtempSync(join(tmpdir(), 'lexq-cli-arguments-test-'));
const local = new Client({ name: 'unknown-arguments-test', version: '0.0.0' });
await local.connect(
  new StdioClientTransport({
    command: process.execPath,
    args: [CLI, 'serve', '--mcp'],
    cwd: home,
    // Nothing listens on this address, so a call that is not refused fails to connect.
    env: { HOME: home, LEXQ_API_KEY: 'test-key', PARTNER_BASE_URL: 'http://127.0.0.1:9' },
  }),
);

const tools = [];
let cursor;
do {
  const page = await local.listTools(cursor ? { cursor } : {});
  tools.push(...page.tools);
  cursor = page.nextCursor;
} while (cursor);

const takeArguments = tools.filter(
  (tool) => Object.keys(tool.inputSchema.properties ?? {}).length > 0,
);
const accepted = [];
for (const { name } of takeArguments) {
  const result = await local.callTool({ name, arguments: { unlisted: true } });
  if (!result.isError || !result.content?.[0]?.text?.includes('"unlisted"')) accepted.push(name);
}
check(
  `each of the ${takeArguments.length} tools that take arguments refuses one it does not list`,
  takeArguments.length > 0 && accepted.length === 0,
  `accepted by: ${accepted.join(', ')}`,
);

/** The paths of the objects in `schema` that take a field they do not list. */
function openObjects(schema, path) {
  if (typeof schema !== 'object' || schema === null) return [];
  const nested = Object.entries(schema).flatMap(([key, value]) =>
    openObjects(value, `${path}.${key}`),
  );
  return schema.type === 'object' && schema.additionalProperties !== false
    ? [path, ...nested]
    : nested;
}
const open = takeArguments.flatMap((tool) => openObjects(tool.inputSchema, tool.name));
check(
  'no object in their inputs takes a field it does not list',
  open.length === 0,
  open.join(', '),
);

await local.close();
rmSync(home, { recursive: true, force: true });

console.log(`\n  ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
