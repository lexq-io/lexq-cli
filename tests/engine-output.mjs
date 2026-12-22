#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════
// LexQ CLI — Engine Output Test
// ═══════════════════════════════════════════════════════════════
//
// A command and the stdio MCP server show what LexQ returned, without the { result, data }
// envelope. Numbers keep the text LexQ wrote: 1.50 is not printed as 1.5, 0.0000001 not as
// 1e-7, and a floating-point value written as 50.0 stays 50.0 in JSON while a table still
// formats it. A refusal puts LexQ's code under errorCode, the name the error envelope gives it,
// and keeps the envelope's data, such as the traces of a dry run whose action failed. A command
// run with no API key sends nothing and prints AUTH with status 401. A number typed in --json or
// in a tool argument that carries JSON as text reaches LexQ as typed.
//
// The suite drives the built CLI and `lexq serve --mcp` against a stub HTTP server.
//
// Usage:
//   pnpm build && node tests/engine-output.mjs
//
// No network, no API key, no engine — the stub listens on 127.0.0.1.
// ═══════════════════════════════════════════════════════════════

import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../dist/index.js', import.meta.url));

const GREEN = '\x1b[0;32m';
const RED = '\x1b[0;31m';
const DIM = '\x1b[2m';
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

if (!existsSync(CLI)) {
  console.error(`ERROR: ${CLI} not found — run "pnpm build" first.`);
  process.exit(1);
}

// ── Fixtures ───────────────────────────────────────────────────
// Written as text: an object literal would lose the very spellings under test.

// RFC 9562 UUIDs, since the MCP tools validate their version and variant bits.
const GROUP = '11111111-1111-4111-8111-111111111111';
const OK = '22222222-2222-4222-8222-222222222222';
const FAILS = '33333333-3333-4333-8333-333333333333';
const TOO_LARGE = '44444444-4444-4444-8444-444444444444';
const ERROR_ON_200 = '55555555-5555-4555-8555-555555555555';
const NOT_LEXQ = '66666666-6666-4666-8666-666666666666';
const WITH_TEMPLATE = '77777777-7777-4777-8777-777777777777';

const FACTS = '{"amount":1.50,"rate":0.0000001,"count":3}';

const dryRun =
  '{"result":"SUCCESS","data":{"versionNo":2,"latencyMs":3,' +
  '"inputFacts":{"amount":1.50,"rate":0.0000001,"count":3},"inputContexts":{},' +
  '"mutatedFacts":{"amount":1.35},"generatedVariables":{"amount__delta":-0.15},' +
  '"executionTraces":[],"decisionTraces":[]}}';

// What LexQ sends when an action fails during a dry run: the error, and the traces under data.
const TRACES =
  `{"executionTraces":[{"policyGroupId":"${GROUP}","policyVersionId":"${FAILS}",` +
  '"ruleId":"r-1","ruleName":"Add points","matched":true,"matchExpression":"true",' +
  '"generatedActions":[{"type":"MUTATE_FACT","parameters":{"targetVar":"points",' +
  '"method":"PERCENTAGE","operator":"ADD","operand":10.0}}]}],' +
  `"decisionTraces":[{"ruleId":"r-1","ruleName":"Add points","policyGroupId":"${GROUP}",` +
  `"policyVersionId":"${FAILS}","status":"ERROR","reasonCode":"ACTION_ERROR","reasonDetail":"ACT-037"}]}`;

const ACT_037 =
  "MUTATE_FACT reads the value of 'points' as a number, but that value is null or not a number. Send a number for 'points'.";
const actionFailed = JSON.stringify({ result: 'ERROR', errorCode: 'ACT-037', message: ACT_037 }).replace(
  /}$/,
  `,"data":${TRACES}}`,
);

const tooLarge = '{"result":"ERROR","errorCode":"P-064","message":"The value at facts.amount is too large."}';

// Floating-point values as the engine writes them: a whole ratio keeps its ".0".
const simulation =
  `{"result":"SUCCESS","data":{"simulationId":"sim-1","policyGroupId":"${GROUP}",` +
  '"policyGroupName":"Payouts","targetVersionName":"v3","baselineVersionName":"v2",' +
  '"status":"COMPLETED","progress":100,' +
  '"summary":{"totalRecords":10,"processedRecords":10,"errorRecords":0,"matchedRecords":5,' +
  '"executionTimeMs":12,"matchRate":50.0},' +
  '"metricSummary":{"targetVariable":"payout","aggregationType":"SUM","baselineValue":100.00,' +
  '"simulatedValue":120.00,"delta":20.00,"deltaPercentage":20.0,"distribution":null},' +
  '"policyImpact":{"policyVersionId":"v-3","comparison":{"baselineVersionId":"v-2",' +
  '"difference":{"matchedCountDelta":1,"matchedRateDelta":10.0,"metricValueDelta":20.00}}},' +
  '"ruleStats":[],"sampleErrors":[],"note":null,' +
  '"createdAt":"2026-01-05T10:00:00Z","completedAt":"2026-01-05T10:04:48Z"}}';

const simulations =
  '{"result":"SUCCESS","data":{"content":[{"simulationId":"sim-1-abcdef",' +
  `"policyGroupId":"${GROUP}","policyGroupName":"Payouts","policyGroupArchivedAt":null,` +
  '"policyVersionId":"v-3","baselinePolicyVersionId":"v-2","targetVersionName":"v3",' +
  '"baselineVersionName":"v2","status":"COMPLETED","progress":100,"totalRecords":10,' +
  '"errorRecords":0,"matchRate":50.0,"note":null,"createdAt":"2026-01-05T10:00:00Z",' +
  '"completedAt":"2026-01-05T10:04:48Z"}],"totalElements":1,"totalPages":1,"pageNo":0,"pageSize":20}}';

const profile =
  '{"result":"SUCCESS","data":{"from":"2026-01-05T00:00:00Z","to":"2026-01-05T01:00:00Z",' +
  '"ruleCacheState":"HIT","policyVersionId":"v-3","summary":[],"baselines":[],"droppedRows":0,' +
  '"rules":[{"ruleId":"r-1","phases":[{"phase":"CONDITION","stats":{"n":100,"minNanos":1000,' +
  '"maxNanos":9000,"p50Nanos":2000000,"p95Nanos":null,"p99Nanos":null},' +
  '"baselineMultiple":2.0,"flagged":true}]}]}}';

const uploadRefused =
  '{"result":"ERROR","errorCode":"AN-014","message":"Failed to parse dataset file. Check format (JSON array or CSV with header)."}';

const versionNotFound = '{"result":"ERROR","errorCode":"P-002","message":"Policy version not found."}';

// A dataset template in JSON is a file, not an envelope, and its Content-Disposition header says so.
const template = '[ {\n  "amount" : 1.50\n} ]';
const templateHeaders = { 'content-disposition': 'attachment; filename="template.json"' };

const stats =
  '{"result":"SUCCESS","data":{"totalExecutions":10,"successCount":10,"noMatchCount":0,' +
  '"failureCount":0,"successRate":100.0,"avgLatencyMs":12.0}}';

function route(path) {
  if (path.endsWith(`/dry-run/versions/${OK}`)) return [200, dryRun];
  if (path.endsWith(`/dry-run/versions/${FAILS}`)) return [400, actionFailed];
  if (path.endsWith(`/dry-run/versions/${TOO_LARGE}`)) return [400, tooLarge];
  if (path.endsWith(`/dry-run/versions/${ERROR_ON_200}`)) return [200, actionFailed];
  // A gateway's own refusal: JSON, but not LexQ's envelope.
  if (path.endsWith(`/dry-run/versions/${NOT_LEXQ}`)) return [403, '{"message":"Forbidden","data":{"gatewayRequest":"gw-1"}}'];
  if (path.endsWith('/schema/facts')) return [200, '{"result":"SUCCESS","data":{"id":"f-1","key":"tier"}}'];
  if (path.endsWith('/analytics/simulations/sim-1')) return [200, simulation];
  if (path.endsWith('/analytics/simulations')) return [200, simulations];
  if (path.endsWith(`/policy-groups/${GROUP}/profile`)) return [200, profile];
  if (path.endsWith('/execution/history/stats')) return [200, stats];
  if (path.endsWith('/analytics/datasets/upload')) return [400, uploadRefused];
  if (path.endsWith(`/versions/${WITH_TEMPLATE}/dataset-template`)) return [200, template, templateHeaders];
  if (path.endsWith('/dataset-template')) return [404, versionNotFound];
  return [404, '{"result":"ERROR","errorCode":"NOT_FOUND","message":"no fixture"}'];
}

// ── Stub server ────────────────────────────────────────────────

/** Every request the stub received, with its body as sent. */
const received = [];
const server = createServer((req, res) => {
  let body = '';
  req.setEncoding('utf-8');
  req.on('data', (chunk) => (body += chunk));
  req.on('end', () => {
    const path = new URL(req.url ?? '/', 'http://stub').pathname;
    received.push({ method: req.method, path, body });
    const [status, answer, headers] = route(path);
    res.writeHead(status, { 'content-type': 'application/json', ...headers });
    res.end(answer);
  });
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}/api/v1/partners`;

// A port nothing listens on: bound once, then released.
const closed = createServer();
await new Promise((resolve) => closed.listen(0, '127.0.0.1', resolve));
const closedUrl = `http://127.0.0.1:${closed.address().port}/api/v1/partners`;
await new Promise((resolve) => closed.close(resolve));

const home = mkdtempSync(join(tmpdir(), 'lexq-cli-output-test-'));

// Async on purpose: the stub server runs in this process, so a blocking spawn would
// deadlock — the child's request could never be answered.
function run(args) {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [CLI, '--no-color', ...args],
      { env: { PATH: process.env.PATH, HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf-8');
    child.stderr.setEncoding('utf-8');
    child.stdout.on('data', (c) => (stdout += c));
    child.stderr.on('data', (c) => (stderr += c));
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

const cli = (...args) => run(['--api-key', 'test-key', '--base-url', baseUrl, ...args]);

/** `lexq serve --mcp`, spoken to over stdio. */
async function mcp(partnerBaseUrl) {
  const child = spawn(process.execPath, [CLI, 'serve', '--mcp'], {
    env: { PATH: process.env.PATH, HOME: home, LEXQ_API_KEY: 'test-key', PARTNER_BASE_URL: partnerBaseUrl },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const pending = new Map();
  let buffer = '';
  let id = 0;
  child.stdout.setEncoding('utf-8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (message.id !== undefined && pending.has(message.id)) {
        pending.get(message.id)(message);
        pending.delete(message.id);
      }
    }
  });
  const rpc = (method, params) =>
    new Promise((resolve, reject) => {
      const myId = ++id;
      pending.set(myId, resolve);
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: myId, method, params }) + '\n');
      setTimeout(() => reject(new Error(`${method} timed out`)), 15_000).unref();
    });
  await rpc('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'engine-output-test', version: '0.0.0' },
  });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  return {
    call: async (name, args) => (await rpc('tools/call', { name, arguments: args })).result,
    stop: () => child.kill(),
  };
}

const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};
const sentTo = (suffix) => received.filter((r) => r.path.endsWith(suffix)).at(-1)?.body ?? '';

console.log(`\n  ${DIM}stub: ${baseUrl}${NC}\n`);

// ── CLI commands ───────────────────────────────────────────────

// 1. A dry run sends the facts as typed and prints LexQ's numbers as LexQ wrote them.
{
  const r = await cli('analytics', 'dry-run', '--version-id', OK, '--json', `{"facts":${FACTS}}`);
  const sent = sentTo(`/dry-run/versions/${OK}`);
  check('cli dry-run: exits 0', r.status === 0, `status ${r.status} — ${r.stderr.trim()}`);
  check('cli dry-run: sends 1.50 as typed', sent.includes('"amount":1.50'), sent);
  check('cli dry-run: sends 0.0000001 as typed', sent.includes('"rate":0.0000001'), sent);
  check('cli dry-run: prints 1.50, not 1.5', r.stdout.includes('"amount": 1.50'), r.stdout);
  check('cli dry-run: prints 0.0000001, not 1e-7', r.stdout.includes('"rate": 0.0000001'), r.stdout);
  check('cli dry-run: no envelope', parse(r.stdout)?.result === undefined && parse(r.stdout)?.versionNo === 2, r.stdout);
  check('cli dry-run: no preserved number leaked as an object', !r.stdout.includes('isLosslessNumber'), r.stdout);
}

// 2. A run that fails partway prints the code, message and status, and the traces LexQ sent.
{
  const r = await cli('analytics', 'dry-run', '--version-id', FAILS, '--json', `{"facts":${FACTS}}`);
  const out = parse(r.stderr);
  check('cli failure: exits 1', r.status === 1, `status ${r.status}`);
  check(
    'cli failure: errorCode, message and status',
    out?.errorCode === 'ACT-037' && out?.message === ACT_037 && out?.status === 400,
    r.stderr,
  );
  check(
    'cli failure: data carries the traces LexQ sent',
    out?.data?.executionTraces?.[0]?.ruleName === 'Add points' &&
      out?.data?.decisionTraces?.[0]?.status === 'ERROR' &&
      out?.data?.decisionTraces?.[0]?.reasonDetail === 'ACT-037',
    r.stderr,
  );
  check('cli failure: numbers in data keep their text', r.stderr.includes('"operand": 10.0'), r.stderr);
  check('cli failure: nothing on stdout', r.stdout === '', r.stdout);
}

// 3. A refusal without data prints no data field.
{
  const r = await cli('analytics', 'dry-run', '--version-id', TOO_LARGE, '--json', `{"facts":${FACTS}}`);
  const out = parse(r.stderr);
  check(
    'cli refusal: errorCode, message and status',
    out?.errorCode === 'P-064' && out?.status === 400 && typeof out?.message === 'string',
    r.stderr,
  );
  check('cli refusal: no data field', out !== undefined && !('data' in out), r.stderr);
  check('cli refusal: no error field beside errorCode', out !== undefined && !('error' in out), r.stderr);
}

// An error envelope that arrives with a 2xx status is still a failure, and keeps its data.
{
  const r = await cli('analytics', 'dry-run', '--version-id', ERROR_ON_200, '--json', `{"facts":${FACTS}}`);
  const out = parse(r.stderr);
  check(
    'cli error envelope on 200: fails with its data',
    r.status === 1 && out?.status === 200 && out?.data?.decisionTraces?.[0]?.reasonDetail === 'ACT-037',
    r.stderr,
  );
}

// A refusal that is not LexQ's envelope carries no data, even when its body has a data field.
{
  const r = await cli('analytics', 'dry-run', '--version-id', NOT_LEXQ, '--json', `{"facts":${FACTS}}`);
  const out = parse(r.stderr);
  check(
    'cli refusal not from LexQ: status, and no data',
    r.status === 1 && out?.status === 403 && !('data' in (out ?? {})) && !r.stderr.includes('gatewayRequest'),
    r.stderr,
  );
}

// A command that asks for a file prints the code, message and status LexQ sent when it is refused.
{
  const r = await cli('analytics', 'dataset', 'template', '--group-id', GROUP, '--version-id', OK);
  const out = parse(r.stderr);
  check(
    'cli dataset template refusal: errorCode, message and status',
    r.status === 1 && out?.errorCode === 'P-002' && out?.message === 'Policy version not found.' && out?.status === 404,
    r.stderr,
  );
}

// A JSON file is printed as LexQ sent it, with its layout and its numbers.
{
  const r = await cli(
    ...['analytics', 'dataset', 'template', '--group-id', GROUP, '--version-id', WITH_TEMPLATE],
    ...['--as', 'json'],
  );
  check(
    'cli dataset template --as json: prints the file as sent',
    r.status === 0 && r.stdout === `${template}\n`,
    r.stdout + r.stderr,
  );
}

// A command run with no API key sends nothing and prints AUTH with status 401. `auth whoami` looks
// for the key itself, and prints the same error as a command that leaves it to the API client. HOME
// holds no stored key.
{
  const sentBefore = received.length;
  for (const [name, args] of [
    ['groups list', ['groups', 'list']],
    ['auth whoami', ['auth', 'whoami']],
    ['dataset template', ['analytics', 'dataset', 'template', '--group-id', GROUP, '--version-id', OK]],
  ]) {
    const r = await run(['--base-url', baseUrl, ...args]);
    const out = parse(r.stderr);
    check(
      `cli ${name} with no API key: AUTH and status 401`,
      r.status === 1 && out?.errorCode === 'AUTH' && out?.status === 401,
      r.stderr,
    );
  }
  check('cli with no API key: sends nothing', received.length === sentBefore, `${received.length - sentBefore} sent`);
}

// Every --json body goes through the same parser: a value domain keeps its numbers as typed.
{
  const json = '{"key":"tier","name":"Tier","type":"NUMBER","valueDomain":{"min":0.10,"max":12345678901234567890.5}}';
  const r = await cli('facts', 'create', '--json', json);
  const sent = sentTo('/schema/facts');
  check('cli facts create --json: exits 0', r.status === 0, `status ${r.status} — ${r.stderr.trim()}`);
  check(
    'cli facts create --json: sends the value domain as typed',
    sent.includes('"min":0.10') && sent.includes('"max":12345678901234567890.5'),
    sent,
  );
}

// The other commands that take --json send it the same way. The stub records a body before it
// answers, so a path it has no fixture for still shows what was sent.
for (const [args, path] of [
  [['groups', 'update', '--id', GROUP], `/policy-groups/${GROUP}`],
  [['versions', 'create', '--group-id', GROUP], `/policy-groups/${GROUP}/versions`],
  [['webhook-subscriptions', 'save'], '/webhook-subscriptions'],
]) {
  await cli(...args, '--json', '{"name":"n","weight":1.50}');
  const sent = sentTo(path);
  check(`cli ${args.slice(0, 2).join(' ')} --json: sends 1.50 as typed`, sent.includes('"weight":1.50'), sent);
}

// A key repeated with different values is refused, and nothing is sent.
{
  const before = received.length;
  const r = await cli('groups', 'update', '--id', GROUP, '--json', '{"name":"a","name":"b"}');
  check(
    'cli groups update --json: refuses a key repeated with different values and sends nothing',
    r.status === 1 && received.length === before,
    `status ${r.status} — sent ${received.length - before} — ${r.stderr.trim()}`,
  );
}

// --file and the numeric flags of facts keep the text as well.
{
  const file = join(home, 'request.json');
  writeFileSync(file, '{"facts":{"amount":0.10}}');
  await cli('analytics', 'dry-run', '--version-id', OK, '--file', file);
  const sent = sentTo(`/dry-run/versions/${OK}`);
  check('cli dry-run --file: sends 0.10 as written', sent.includes('"amount":0.10'), sent);

  await cli('facts', 'create', '--key', 'ratio', '--name', 'Ratio', '--type', 'NUMBER', '--min', '0.10', '--max', '1.50');
  const flags = sentTo('/schema/facts');
  check(
    'cli facts create --min --max: sends 0.10 and 1.50 as typed',
    flags.includes('"min":0.10') && flags.includes('"max":1.50'),
    flags,
  );
}

// 4. Tables format floating-point values the engine writes with a ".0".
{
  const table = await cli('--format', 'table', 'analytics', 'simulation', 'status', '--id', 'sim-1');
  check('table status: exits 0', table.status === 0, `status ${table.status} — ${table.stderr.trim()}`);
  check('table status: match rate', table.stdout.includes('Match Rate: 50.0%'), table.stdout);
  check('table status: change', table.stdout.includes('Change:     +20.0%'), table.stdout);
  check('table status: rate delta', table.stdout.includes('Rate Δ:     +10.0%'), table.stdout);
  check('table status: exact decimals as written', table.stdout.includes('Baseline:   100.00'), table.stdout);

  const json = await cli('--format', 'json', 'analytics', 'simulation', 'status', '--id', 'sim-1');
  check('json status: exits 0', json.status === 0, `status ${json.status} — ${json.stderr.trim()}`);
  check(
    'json status: ratios printed as LexQ wrote them',
    json.stdout.includes('"matchRate": 50.0') &&
      json.stdout.includes('"deltaPercentage": 20.0') &&
      json.stdout.includes('"matchedRateDelta": 10.0'),
    json.stdout,
  );

  const list = await cli('--format', 'table', 'analytics', 'simulation', 'list');
  check('table list: exits 0', list.status === 0, `status ${list.status} — ${list.stderr.trim()}`);
  check('table list: match rate', list.stdout.includes('50.0%'), list.stdout);

  const prof = await cli('--format', 'table', 'profile', GROUP);
  check('table profile: exits 0', prof.status === 0, `status ${prof.status} — ${prof.stderr.trim()}`);
  check('table profile: baseline multiple', prof.stdout.includes('2.0×'), prof.stdout);

  const hist = await cli('--format', 'table', 'history', 'stats');
  check('table history stats: exits 0', hist.status === 0, `status ${hist.status} — ${hist.stderr.trim()}`);
  check(
    'table history stats: values as LexQ wrote them',
    hist.stdout.includes('100.0%') && hist.stdout.includes('12.0ms'),
    hist.stdout,
  );
}

// ── stdio MCP server ───────────────────────────────────────────

const server1 = await mcp(baseUrl);

// 5. A tool result is the data, with LexQ's numbers, and the tool sends the facts as written.
{
  const r = await server1.call('lexq_dry_run', { versionId: OK, facts: FACTS });
  const text = r?.content?.[0]?.text ?? '';
  const sent = sentTo(`/dry-run/versions/${OK}`);
  check('mcp dry-run: not an error', r?.isError !== true, JSON.stringify(r));
  check('mcp dry-run: prints 1.50 and 0.0000001', text.includes('"amount": 1.50') && text.includes('"rate": 0.0000001'), text);
  check('mcp dry-run: sends 1.50 as written', sent.includes('"amount":1.50'), sent);
}

// 6. A call LexQ refuses returns what a failed command prints, data included.
{
  const r = await server1.call('lexq_dry_run', { versionId: FAILS, facts: FACTS });
  const text = r?.content?.[0]?.text ?? '';
  const out = parse(text);
  check('mcp failure: isError', r?.isError === true, JSON.stringify(r));
  check(
    'mcp failure: errorCode, message and status',
    out?.errorCode === 'ACT-037' && out?.message === ACT_037 && out?.status === 400,
    text,
  );
  check(
    'mcp failure: data carries the traces',
    out?.data?.decisionTraces?.[0]?.reasonDetail === 'ACT-037' && text.includes('"operand": 10.0'),
    text,
  );
}

// 7. A refusal without data.
{
  const r = await server1.call('lexq_dry_run', { versionId: TOO_LARGE, facts: FACTS });
  const out = parse(r?.content?.[0]?.text ?? '');
  check(
    'mcp refusal: errorCode and status, no data',
    r?.isError === true && out?.errorCode === 'P-064' && out?.status === 400 && !('data' in (out ?? {})),
    JSON.stringify(r),
  );
  check('mcp refusal: no error field beside errorCode', out !== undefined && !('error' in out), JSON.stringify(r));
}

// 8. The local file upload fails in the same fields: a file it will not read with CLI_ERROR,
//    LexQ's refusal with its code and status.
{
  const local = await server1.call('lexq_dataset_upload_file', { file: 'relative/data.csv' });
  const out = parse(local?.content?.[0]?.text ?? '');
  check(
    'mcp upload, not read: CLI_ERROR with the reason',
    local?.isError === true && out?.errorCode === 'CLI_ERROR' && String(out?.message).includes('absolute path'),
    JSON.stringify(local),
  );

  const file = join(home, 'data.csv');
  writeFileSync(file, 'amount\n1.50\n');
  const refusedUpload = await server1.call('lexq_dataset_upload_file', { file });
  const refusal = parse(refusedUpload?.content?.[0]?.text ?? '');
  check(
    'mcp upload, refused by LexQ: errorCode and status',
    refusedUpload?.isError === true && refusal?.errorCode === 'AN-014' && refusal?.status === 400,
    JSON.stringify(refusedUpload),
  );
}

server1.stop();

// 9. A call that never reaches LexQ fails with the CLI's own code.
{
  const server2 = await mcp(closedUrl);
  const r = await server2.call('lexq_dry_run', { versionId: OK, facts: FACTS });
  const out = parse(r?.content?.[0]?.text ?? '');
  check(
    'mcp unreachable: CLI_ERROR with a message and no status',
    r?.isError === true && out?.errorCode === 'CLI_ERROR' && typeof out?.message === 'string' && !('status' in (out ?? {})),
    JSON.stringify(r),
  );
  server2.stop();
}

server.close();
rmSync(home, { recursive: true, force: true });

console.log(`\n  ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
