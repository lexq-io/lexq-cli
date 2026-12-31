#!/usr/bin/env node
// ---------------------------------------------------------------
// LexQ CLI: ID Test
// ---------------------------------------------------------------
//
// An ID goes back to LexQ exactly as LexQ returned it. This test checks two things:
//
// - An MCP tool argument named like an ID, except those in ANY_TEXT, takes any ID made of letters,
//   digits, `-` and `_`, a UUID or not, and refuses any other text before the tool calls the API.
//   That includes an empty ID: where the ID is optional, it would count as not sent, and
//   lexq_history_list would return the history of every group.
// - A table prints an ID in full, on one line, to be copied into the next command. Other long cells
//   are still cut.
//
// The tools run on an in-memory server whose callApi records each request, so a call that recorded
// nothing was refused. The commands talk to a stub on 127.0.0.1 with an empty HOME.
//
// Usage:
//   pnpm build && node tests/ids.mjs
// ---------------------------------------------------------------

import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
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

const show = (value) => JSON.stringify(value).slice(0, 600);

/** The n-th ID of each kind: a UUID, and one that is not. */
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const other = (n) => `Sample-ID_${String(n).padStart(32, '0')}`;

// ── MCP tools ──

console.log('\n  MCP tools\n');

const { registerAllTools } = await import(TOOLS);

/** Requests the tools gave to callApi. call() empties it first. */
const requests = [];
const server = new McpServer({ name: 'ids-test', version: '0.0.0' });
registerAllTools(server, async (method, path, opts) => {
  requests.push({ method, path, params: opts?.params, body: opts?.body });
  return { content: [{ type: 'text', text: '{}' }] };
});
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
const client = new Client({ name: 'ids-test', version: '0.0.0' });
await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

const tools = [];
let cursor;
do {
  const page = await client.listTools(cursor ? { cursor } : {});
  tools.push(...page.tools);
  cursor = page.nextCursor;
} while (cursor);

/** Whether the schema in `tools/list` is that of an ID, or of a list of IDs. */
const isId = (schema) => (schema.items ?? schema).pattern === '^[A-Za-z0-9_-]+$';

const args = tools.flatMap((tool) =>
  Object.entries(tool.inputSchema.properties ?? {}).map(([arg, schema]) => ({ tool, arg, schema })),
);
const ids = args.filter(({ schema }) => isId(schema));
const named = ({ tool, arg }) => `${tool.name}.${arg}`;

/** Named like an ID, but passed on unchecked: two search filters, and the trace to replay. */
const ANY_TEXT = [
  'lexq_history_list.traceId',
  'lexq_pii_reveals_list.traceId',
  'lexq_replay_decision.traceId',
];
const unchecked = args.filter(({ arg, schema }) => /^id$|Ids?[AB]?$/.test(arg) && !isId(schema));
check(
  'every argument named like an ID has the ID schema, except the ones that take any text',
  ids.length > 0 && show(unchecked.map(named).sort()) === show(ANY_TEXT),
  show(unchecked.map(named)),
);

/** A value that an argument accepts, read from its schema. `id` goes wherever an ID does. */
function valueFor(schema, id) {
  if (schema.type === 'array') return [valueFor(schema.items, id)];
  if (isId(schema)) return id;
  if (schema.enum) return schema.enum[0];
  if (schema.type === 'boolean') return true;
  if (schema.type === 'number' || schema.type === 'integer') return schema.minimum ?? 1;
  if (schema.format === 'uri') return 'https://example.com';
  return '{}'; // a memo, a date, or JSON as text
}

/** Calls the tool with its required arguments, and with `id` as the argument under test. */
async function call({ tool, arg, schema }, id) {
  const { properties, required = [] } = tool.inputSchema;
  requests.length = 0;
  const result = await client.callTool({
    name: tool.name,
    arguments: {
      ...Object.fromEntries(required.map((name) => [name, valueFor(properties[name], uuid(1))])),
      [arg]: valueFor(schema, id),
    },
  });
  return { isError: result.isError === true, text: result.content?.[0]?.text ?? '' };
}

for (const id of [uuid(9), other(9)]) {
  const failed = [];
  for (const target of ids) {
    const { isError, text } = await call(target, id);
    if (isError || requests.length !== 1 || !show(requests).includes(id)) {
      failed.push(`${named(target)}: ${text} ${show(requests)}`);
    }
  }
  check(
    `each ID argument takes ${id} and sends it unchanged`,
    ids.length > 0 && failed.length === 0,
    failed.slice(0, 3).join('; '),
  );
}

for (const id of ['', ' ', `${other(9)} `, `${other(9)}\n`, `${other(9)}/versions`, '..', 'a?b']) {
  const failed = [];
  for (const target of ids) {
    const { isError, text } = await call(target, id);
    if (!isError || !text.includes(target.arg) || requests.length > 0) {
      failed.push(`${named(target)}: ${text} ${show(requests)}`);
    }
  }
  check(
    `each ID argument refuses ${JSON.stringify(id)}, and nothing reaches the API`,
    ids.length > 0 && failed.length === 0,
    failed.slice(0, 3).join('; '),
  );
}

await client.close();

// ── Tables ──

console.log('\n  Tables\n');

const AT = '2026-01-05T10:00:00Z';
const LONG_NAME = 'A name that is longer than a cell of any of these tables may be';

const page = (content) => ({
  content,
  totalElements: content.length,
  totalPages: 1,
  pageNo: 0,
  pageSize: 20,
});

/** Two rows that differ only in the ID that the table prints. */
const rows = (key, fields) => [uuid(1), other(2)].map((id) => ({ ...fields, [key]: id }));

/** Each command that lists IDs, the path it requests, and the data it gets back. */
const LISTS = [
  [
    'groups list',
    'policy-groups',
    rows('id', { name: LONG_NAME, status: 'ACTIVE', priority: 1, updatedAt: AT }),
  ],
  [
    `versions list --group-id ${other(3)}`,
    `policy-groups/${other(3)}/versions`,
    page(rows('id', { versionNo: 1, status: 'DRAFT', createdAt: AT })),
  ],
  [
    `rules list --group-id ${other(3)} --version-id ${other(4)}`,
    `policy-groups/${other(3)}/versions/${other(4)}/rules`,
    rows('id', { name: 'VIP', priority: 1, isEnabled: true }),
  ],
  ['facts list', 'schema/facts', page(rows('id', { key: 'age', name: 'Age', type: 'NUMBER' }))],
  [
    'deploy history',
    'deployments',
    page(rows('id', { deploymentType: 'DEPLOY', versionNo: 1, deployedAt: AT })),
  ],
  [
    'deploy overview',
    'deployments/overview',
    rows('groupId', { groupName: 'Checkout', groupStatus: 'ACTIVE', lastDeployedAt: AT }),
  ],
  [
    'history list',
    'execution/history',
    page(rows('traceId', { status: 'SUCCESS', isMatched: true, latencyMs: 3, executedAt: AT })),
  ],
  [
    'provenance reveal-audits',
    'provenance/reveal-audits',
    page(rows('traceId', { factKey: 'email', revealedByName: 'Kim', revealedAt: AT })),
  ],
  [
    'analytics simulation list',
    'analytics/simulations',
    page(rows('simulationId', { status: 'COMPLETED', matchRate: 50, createdAt: AT })),
  ],
  [
    'replay list',
    'replay/jobs',
    page(rows('jobId', { status: 'COMPLETED', progress: 100, changedCount: 0, createdAt: AT })),
  ],
  [
    'verify list',
    'verifications',
    page(rows('verificationId', { status: 'RUNNING', summary: null, createdAt: AT })),
  ],
  [
    'logs list',
    'failure-logs',
    page(rows('id', { taskType: 'PLATFORM_WEBHOOK', status: 'PENDING', createdAt: AT })),
  ],
  [
    'webhook-subscriptions list',
    'webhook-subscriptions',
    page(rows('id', { name: 'Ops', subscribedEvents: ['DEPLOYED'], payloadFormat: 'GENERIC' })),
  ],
  [
    `profile ${other(3)}`,
    `policy-groups/${other(3)}/profile`,
    {
      policyVersionId: other(4),
      from: AT,
      to: AT,
      ruleCacheState: 'HIT',
      droppedRows: 0,
      summary: [],
      baselines: [],
      rules: rows('ruleId', { phases: [{ phase: 'CONDITION', stats: { n: 1 }, flagged: false }] }),
    },
  ],
];

const answers = new Map(LISTS.map(([, path, data]) => [path, data]));
answers.set(
  'policy-groups/schedules',
  page([{ policyGroupId: other(3), policyGroupName: null, versionNo: 1, status: 'PENDING' }]),
);
const stub = createServer((req, res) => {
  const { pathname } = new URL(req.url ?? '', 'http://127.0.0.1');
  const data = answers.get(pathname.replace('/api/v1/partners/', ''));
  req.resume();
  req.on('end', () => {
    res.writeHead(data ? 200 : 404, { 'content-type': 'application/json' });
    res.end(JSON.stringify(data ? { result: 'SUCCESS', data } : { result: 'ERROR' }));
  });
});
await new Promise((resolve) => stub.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${stub.address().port}/api/v1/partners`;
const home = mkdtempSync(join(tmpdir(), 'lexq-cli-ids-test-'));

/** Runs a command with `--format table`. Async, since the stub runs in this process. */
function table(command) {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [
        ...[CLI, '--no-color', '--format', 'table', '--api-key', 'test-key', '--base-url', baseUrl],
        ...command.split(' '),
      ],
      { env: { PATH: process.env.PATH, HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf-8');
    child.stderr.setEncoding('utf-8');
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('close', (status) =>
      resolve({ status, stdout, detail: `${status} ${stderr}${stdout}` }),
    );
  });
}

for (const [command] of LISTS) {
  const { status, stdout, detail } = await table(command);
  check(
    `${command.split(/ (?:--|Sample-)/)[0]} prints each ID in full`,
    status === 0 && stdout.includes(uuid(1)) && stdout.includes(other(2)),
    detail,
  );
}
{
  const { stdout, detail } = await table('groups list');
  check(
    'a cell that is not an ID is still cut',
    stdout.includes(`${LONG_NAME.slice(0, 24)}…`) && !stdout.includes(LONG_NAME),
    detail,
  );
}
{
  const { status, stdout, detail } = await table('deploy schedules');
  check(
    'deploy schedules prints – for a group without a name, not the start of its ID',
    status === 0 && /PENDING +│ – +│ v1/.test(stdout) && !stdout.includes('Sample-'),
    detail,
  );
}

stub.close();
rmSync(home, { recursive: true, force: true });

console.log(`\n  ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
