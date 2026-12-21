#!/usr/bin/env node
// ---------------------------------------------------------------
// LexQ CLI: Path Segment Test
// ---------------------------------------------------------------
//
// Commands and MCP tools put each ID or key into the request path as one segment, as in
// `replay/jobs/<id>/cancel`. A `/` in a value adds segments, so an ID such as `<id>/versions/<id>`
// would turn a group delete into a version delete. The URL parser also removes a `..` segment
// together with the one before it. This test checks three things:
//
// - The seven MCP tools that took any string for a path argument accept a value of the form
//   LexQ returns, and refuse, before calling the API, a value that would change the path. Their
//   callApi records the requests it is given instead of sending them.
// - A command refuses such a value before it sends the request, also on a dry run, and prints the
//   refusal as JSON on stderr. The commands talk to a stub on 127.0.0.1 with an empty HOME.
// - In src/, every request path that holds a value is built with apiPath, which checks each value,
//   and the fixed part of every request path is made of plain segments.
//
// Usage:
//   pnpm build && node tests/path-segments.mjs
// ---------------------------------------------------------------

import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer, InMemoryTransport } from '@modelcontextprotocol/server';
import { Client } from '@modelcontextprotocol/client';

const CLI = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const TOOLS = fileURLToPath(new URL('../dist/mcp/register.js', import.meta.url));
const SRC = fileURLToPath(new URL('../src/', import.meta.url));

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
const VERSION = '00000000-0000-4000-8000-000000000002';
const JOB = '00000000-0000-4000-8000-000000000003';
const TRACE = '00000000-0000-4000-8000-000000000004';

const REFUSAL =
  "Each ID or key in a request path must be made of A-Z, a-z, 0-9, '-', '_', '.' and '~', and cannot be empty, '.' or '..'. Pass IDs and keys exactly as LexQ returned them.";

const show = (value) => JSON.stringify(value).slice(0, 400);

// -- MCP tools ---------------------------------------------------

console.log('\n  MCP tools\n');

const { registerAllTools } = await import(TOOLS);

const requests = [];
const server = new McpServer({ name: 'path-segments-test', version: '0.0.0' });
registerAllTools(server, async (method, path) => {
  requests.push(`${method} ${path}`);
  return { content: [{ type: 'text', text: '{}' }] };
});
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
const client = new Client({ name: 'path-segments-test', version: '0.0.0' });
await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

/**
 * Each tool, the argument it puts into the path, a value of the form LexQ returns and the request
 * that value makes, and a value that would make the request somewhere else.
 */
const TOOL_CASES = [
  {
    tool: 'lexq_domain_templates_apply',
    arg: 'template',
    valid: 'ECOMMERCE',
    request: 'POST domain-templates/ECOMMERCE/apply',
    moved: `../replay/jobs/${JOB}/cancel?x=`,
  },
  {
    tool: 'lexq_domain_templates_preview',
    arg: 'template',
    valid: 'AI_AGENT',
    request: 'GET domain-templates/AI_AGENT/preview',
    moved: '../webhook-subscriptions?x=',
  },
  {
    tool: 'lexq_replay_cancel',
    arg: 'jobId',
    valid: JOB,
    request: `POST replay/jobs/${JOB}/cancel`,
    moved: `../../policy-groups/${GROUP}/versions/${VERSION}/clone?x=`,
  },
  {
    tool: 'lexq_replay_status',
    arg: 'jobId',
    valid: JOB,
    request: `GET replay/jobs/${JOB}`,
    moved: '../../webhook-subscriptions',
  },
  {
    tool: 'lexq_replay_export',
    arg: 'jobId',
    valid: JOB,
    request: `GET replay/jobs/${JOB}/export`,
    moved: '../../webhook-subscriptions?x=',
  },
  {
    tool: 'lexq_history_get',
    arg: 'traceId',
    valid: TRACE,
    request: `GET execution/history/${TRACE}`,
    moved: '../../webhook-subscriptions',
  },
  {
    tool: 'lexq_provenance_get',
    arg: 'traceId',
    valid: TRACE,
    request: `GET provenance/${TRACE}`,
    moved: '%2e%2e/webhook-subscriptions',
  },
];

/** Calls a tool and returns its result with the requests that call recorded. */
async function callTool(name, args) {
  requests.length = 0;
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content ?? []).map((block) => block.text).join('\n');
  return { isError: result.isError === true, text, requests: [...requests] };
}

for (const c of TOOL_CASES) {
  const got = await callTool(c.tool, { [c.arg]: c.valid });
  check(
    `${c.tool}: ${c.valid} makes ${c.request}`,
    !got.isError && got.requests.length === 1 && got.requests[0] === c.request,
    show(got),
  );
}

for (const c of TOOL_CASES) {
  const got = await callTool(c.tool, { [c.arg]: c.moved });
  check(
    `${c.tool}: ${JSON.stringify(c.moved)} is refused, and nothing reaches the API`,
    got.isError && got.requests.length === 0 && got.text.includes(c.arg),
    show(got),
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
    if ((req.url ?? '').includes('/dataset-template')) {
      res.writeHead(200, {
        'content-type': 'text/csv',
        'content-disposition': 'attachment; filename="template.csv"',
      });
      res.end('amount\n');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"result":"SUCCESS","data":{}}');
  });
});
await new Promise((resolve) => stub.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${stub.address().port}/api/v1/partners`;
const home = mkdtempSync(join(tmpdir(), 'lexq-cli-path-test-'));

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

/** Runs a command that must be refused, and reports whether it was refused before sending. */
async function refused(label, args) {
  const before = received.length;
  const r = await cli(...args);
  const printed = parse(r.stderr);
  check(
    `${label} is refused before anything is sent`,
    r.status === 1 &&
      printed?.errorCode === 'CLI_ERROR' &&
      printed?.message === REFUSAL &&
      received.length === before,
    `status ${r.status}, stderr ${r.stderr.trim().slice(0, 300)}, sent ${show(received.slice(before))}`,
  );
}

/** Runs a command that must reach the API, and reports whether it made exactly `request`. */
async function sent(label, args, request) {
  const before = received.length;
  const r = await cli(...args);
  const made = received.slice(before);
  check(
    `${label} makes ${request}`,
    r.status === 0 && made.length === 1 && made[0] === request,
    `status ${r.status}, stderr ${r.stderr.trim().slice(0, 300)}, sent ${show(made)}`,
  );
}

await sent(
  'domain-templates preview',
  ['domain-templates', 'preview', '--template', 'ECOMMERCE'],
  'GET /api/v1/partners/domain-templates/ECOMMERCE/preview',
);
await sent('groups get', ['groups', 'get', '--id', GROUP], `GET /api/v1/partners/policy-groups/${GROUP}`);
// The URL parser drops tabs and line breaks, so an ID read from a file with CRLF line endings
// worked, and still does.
await sent(
  'groups get with a line break after the ID',
  ['groups', 'get', '--id', `${GROUP}\r\n`],
  `GET /api/v1/partners/policy-groups/${GROUP}`,
);
await sent(
  'analytics dataset template',
  ['analytics', 'dataset', 'template', '--group-id', GROUP, '--version-id', VERSION],
  `GET /api/v1/partners/analytics/groups/${GROUP}/versions/${VERSION}/dataset-template?format=csv`,
);

await refused('domain-templates apply with a template that leads to a cancel', [
  'domain-templates',
  'apply',
  '--force',
  '--template',
  `../replay/jobs/${JOB}/cancel?x=`,
]);
await refused('replay cancel with an ID that leads to a clone', [
  'replay',
  'cancel',
  '--force',
  '--id',
  `../../policy-groups/${GROUP}/versions/${VERSION}/clone?x=`,
]);
await refused('history get', ['history', 'get', '--id', '../../webhook-subscriptions']);
await refused('provenance get', ['provenance', 'get', '--trace-id', '../webhook-subscriptions']);
await refused('analytics dataset template', [
  'analytics',
  'dataset',
  'template',
  '--group-id',
  '..',
  '--version-id',
  VERSION,
]);
await refused('groups delete with an ID that leads to a version delete', [
  'groups',
  'delete',
  '--force',
  '--id',
  `${GROUP}/versions/${VERSION}`,
]);
await refused('a dry run', ['--dry-run', 'groups', 'get', '--id', '../webhook-subscriptions']);

// Each would make `groups get` request something other than the group it names: a `/` (more
// segments), a dot segment, written as dots, `%2e` or `%2E`, `\` (read as `/`), a tab or line
// break (dropped, leaving `..`), `?` or `#` (the path ends there), or an empty ID, which leaves an
// empty segment.
for (const id of ['x/y', '..', '.', '%2e%2E', '.%2e', '..\\webhook-subscriptions', '.\t.', '.\n.', 'x?y', 'x#y', '']) {
  await refused(`groups get --id ${JSON.stringify(id)}`, ['groups', 'get', '--id', id]);
}

stub.close();
rmSync(home, { recursive: true, force: true });

// -- Source ------------------------------------------------------

console.log('\n  Source\n');

/** A path segment the URL parser leaves as it is, as in src/lib/api-path.ts. */
const PLAIN = /^[A-Za-z0-9._~-]+$/;
const plain = (segment) => PLAIN.test(segment) && segment !== '.' && segment !== '..';

/**
 * Where a request path is written: the path argument of callApi, apiRequest and
 * apiRequestWithMeta, which follows the method, and the first argument of runExport and new URL.
 */
const CALLS = [
  [/\b(?:callApi|apiRequest|apiRequestWithMeta)(?:<[^\n]*?>)?\(/g, true],
  [/\brunExport\(/g, false],
  [/\bnew URL\(/g, false],
];
const METHOD = /^\s*(?:'(?:GET|POST|PUT|PATCH|DELETE)'|[A-Za-z_$][\w$]*)\s*(:)?/;
const ARGUMENT = /^\s*(?:'([^']*)'|apiPath`([^`]*)`|`([^`]*)`|([A-Za-z_$][\w$]*)\s*(:)?)/;

const files = [];
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path);
    else if (path.endsWith('.ts')) files.push(path);
  }
})(SRC);

const problems = [];
let built = 0;
let fixed = 0;
const passed = new Set();
for (const file of files) {
  const text = readFileSync(file, 'utf-8');
  for (const [pattern, withMethod] of CALLS) {
    for (const call of text.matchAll(pattern)) {
      const where = `${relative(SRC, file)}:${text.slice(0, call.index).split('\n').length}`;
      let rest = text.slice(call.index + call[0].length);
      if (withMethod) {
        const method = METHOD.exec(rest);
        if (method?.[1]) continue; // the declaration of the function
        if (!method || !/^\s*,/.test(rest.slice(method[0].length))) {
          problems.push(`${where}: the method is not a literal or a name`);
          continue;
        }
        rest = rest.slice(method[0].length).replace(/^\s*,/, '');
      }
      const arg = ARGUMENT.exec(rest);
      if (arg?.[5]) continue; // the declaration of the function
      if (!arg) {
        problems.push(`${where}: the path is not a literal, an apiPath template or a name`);
      } else if (arg[3] !== undefined && arg[3].includes('${')) {
        problems.push(`${where}: \`${arg[3]}\` puts a value in without apiPath`);
      } else if (arg[4] !== undefined) {
        passed.add(`${relative(SRC, file)} (${arg[4]})`);
      } else {
        const path = arg[1] ?? arg[2] ?? arg[3];
        if (arg[2] !== undefined) built += 1;
        else fixed += 1;
        const segments = path.replace(/\$\{[^}]*\}/g, 'value').split('/');
        if (!segments.every(plain)) problems.push(`${where}: \`${path}\` has a segment that is not plain`);
      }
    }
  }
}

check(
  `every request path that holds a value is built with apiPath (${built} built, ${fixed} fixed)`,
  built > 0 && fixed > 0 && problems.length === 0,
  problems.join('; '),
);
// A name is a path that a caller built and handed on. Only these three places do that.
check(
  'only the client, the stdio server and runExport hand a path on',
  show([...passed].sort()) ===
    show([
      'lib/api-client.ts (path)',
      'lib/export.ts (path)',
      'mcp/tools/_shared.ts (path)',
    ]),
  show([...passed].sort()),
);

console.log(`\n  ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
