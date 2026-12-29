#!/usr/bin/env node
// ---------------------------------------------------------------
// LexQ CLI: Query Parameter Test
// ---------------------------------------------------------------
//
// LexQ ignores, without an error, a query parameter that an endpoint does not read. This test
// checks these parameters:
//
// - lexq_logs_list sends its keyword as searchKeyword, the name LexQ reads and
//   `lexq logs list --keyword` sends. A stub callApi records each request.
// - `lexq profile --rule` refuses --cache, which LexQ does not read for a single rule, and the
//   command still sends it for the group profile. The commands talk to a stub on 127.0.0.1
//   with an empty HOME.
// - lexq_dataset_template and `lexq analytics dataset template --baseline-version-id` send the
//   baseline as baselinePolicyVersionId. Without one, they send no such parameter, and LexQ picks
//   the baseline.
//
// Usage:
//   pnpm build && node tests/query-params.mjs
// ---------------------------------------------------------------

import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { McpServer, InMemoryTransport } from '@modelcontextprotocol/server';
import { Client } from '@modelcontextprotocol/client';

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

const GROUP = '00000000-0000-4000-8000-000000000001';
const RULE = '00000000-0000-4000-8000-000000000002';
const VERSION = '00000000-0000-4000-8000-000000000003';
const BASELINE = '00000000-0000-4000-8000-000000000004';
const TEMPLATE = `analytics/groups/${GROUP}/versions/${VERSION}/dataset-template`;

const show = (value) => JSON.stringify(value).slice(0, 400);

// -- MCP tool ----------------------------------------------------

console.log('\n  MCP tool\n');

const { registerAllTools } = await import(TOOLS);

const requests = [];
const server = new McpServer({ name: 'query-params-test', version: '0.0.0' });
registerAllTools(server, async (method, path, opts) => {
  requests.push({ method, path, params: opts?.params ?? {} });
  return { content: [{ type: 'text', text: '{}' }] };
});
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
const client = new Client({ name: 'query-params-test', version: '0.0.0' });
await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

{
  const result = await client.callTool({ name: 'lexq_logs_list', arguments: { keyword: 'timeout' } });
  const sent = requests.at(-1);
  check(
    'lexq_logs_list sends keyword as searchKeyword',
    result.isError !== true &&
      requests.length === 1 &&
      sent.path === 'failure-logs' &&
      sent.params.searchKeyword === 'timeout' &&
      !('keyword' in sent.params),
    show(requests),
  );
}

for (const [label, args, params] of [
  ['a baseline', { baselinePolicyVersionId: BASELINE }, { format: 'csv', baselinePolicyVersionId: BASELINE }],
  ['no baseline', {}, { format: 'csv' }],
]) {
  const result = await client.callTool({
    name: 'lexq_dataset_template',
    arguments: { groupId: GROUP, versionId: VERSION, ...args },
  });
  const sent = requests.at(-1);
  check(
    `lexq_dataset_template with ${label}`,
    result.isError !== true && sent.path === TEMPLATE && isDeepStrictEqual(sent.params, params),
    show(sent),
  );
}

await client.close();

// -- Commands ----------------------------------------------------

console.log('\n  Commands\n');

/** Every request the stub received, as `METHOD /path?query`. */
const received = [];
const stub = createServer((req, res) => {
  received.push(`${req.method} ${req.url}`);
  req.resume();
  req.on('end', () => {
    // A template comes back as a file, everything else as an envelope.
    const file = (req.url ?? '').includes('/dataset-template');
    res.writeHead(200, { 'content-type': file ? 'text/csv; charset=utf-8' : 'application/json' });
    res.end(file ? 'amount\r\n100\r\n' : '{"result":"SUCCESS","data":{}}');
  });
});
await new Promise((resolve) => stub.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${stub.address().port}/api/v1/partners`;
const home = mkdtempSync(join(tmpdir(), 'lexq-cli-query-test-'));

// Async on purpose: the stub runs in this process, so a blocking spawn would never be answered.
function cli(...args) {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [CLI, '--no-color', '--api-key', 'test-key', '--base-url', baseUrl, ...args],
      { env: { PATH: process.env.PATH, HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf-8');
    child.stderr.setEncoding('utf-8');
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** Runs a command that must reach the API, and checks the one request it made. */
async function sent(label, args, test) {
  const before = received.length;
  const r = await cli(...args);
  const made = received.slice(before);
  check(
    label,
    r.status === 0 && made.length === 1 && test(new URL(made[0].split(' ')[1], 'http://stub')),
    `status ${r.status}, stderr ${r.stderr.trim().slice(0, 300)}, sent ${show(made)}`,
  );
}

await sent(
  'logs list --keyword sends searchKeyword',
  ['logs', 'list', '--keyword', 'timeout'],
  (url) =>
    url.pathname === '/api/v1/partners/failure-logs' &&
    url.searchParams.get('searchKeyword') === 'timeout' &&
    !url.searchParams.has('keyword'),
);
await sent(
  'profile --cache sends cacheState to the group profile',
  ['profile', GROUP, '--cache', 'MISS'],
  (url) =>
    url.pathname === `/api/v1/partners/policy-groups/${GROUP}/profile` &&
    url.searchParams.get('cacheState') === 'MISS',
);
await sent(
  'profile --rule asks for the rule detail without cacheState',
  ['profile', GROUP, '--rule', RULE],
  (url) =>
    url.pathname === `/api/v1/partners/policy-groups/${GROUP}/profile/rules/${RULE}` &&
    !url.searchParams.has('cacheState'),
);

for (const [label, args, params] of [
  [
    'sends --baseline-version-id as baselinePolicyVersionId',
    ['--baseline-version-id', BASELINE],
    { baselinePolicyVersionId: BASELINE, format: 'csv' },
  ],
  ['sends no baseline without the option', [], { format: 'csv' }],
]) {
  await sent(
    `analytics dataset template ${label}`,
    ['analytics', 'dataset', 'template', '--group-id', GROUP, '--version-id', VERSION, ...args],
    (url) =>
      url.pathname === `/api/v1/partners/${TEMPLATE}` &&
      isDeepStrictEqual(Object.fromEntries(url.searchParams), params),
  );
}

{
  const before = received.length;
  const r = await cli('profile', GROUP, '--rule', RULE, '--cache', 'MISS');
  const printed = parse(r.stderr);
  check(
    'profile --rule with --cache is refused before anything is sent',
    r.status === 1 &&
      printed?.errorCode === 'CLI_ERROR' &&
      printed?.message ===
        '--cache does not apply with --rule: a rule detail lists each cache state separately.' &&
      received.length === before,
    `status ${r.status}, stderr ${r.stderr.trim().slice(0, 300)}, sent ${show(received.slice(before))}`,
  );
}

stub.close();
rmSync(home, { recursive: true, force: true });

console.log(`\n  ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
