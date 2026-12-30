#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════
// LexQ CLI — Simulation Decision Changes Display Test
// ═══════════════════════════════════════════════════════════════
//
// `lexq analytics simulation status --format table` prints the decision changes of a simulation
// that compared a baseline version. Each effect row carries an action's parameters, which a user
// wrote into a rule, so they are printed as JSON with these characters escaped: the C0 controls,
// DEL, the C1 controls, the line and paragraph separators, and the text-direction controls.
// The execution time and every count in the table that is not a metric value are written with the
// same thousands separator in every locale.
//
// Below the effects, the view names the facts that only the baseline version reads and that are
// missing or have the wrong type in some records, because the comparison may then be inaccurate. A
// failed simulation prints its error code and the reason on one line.
//
// This suite drives the built CLI against a stub HTTP server. The control characters are built
// with String.fromCharCode so this file holds none of them, and the JSON escapes in the fixtures
// are built from a backslash so that JavaScript keeps them as text.
//
// Prerequisites:
//   pnpm build
//
// Usage:
//   node tests/decision-changes.mjs
//
// No network, no API key, no engine — the stub listens on 127.0.0.1.
// ═══════════════════════════════════════════════════════════════

import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../dist/index.js', import.meta.url));

let pass = 0;
let fail = 0;

function check(name, ok, detail) {
  if (ok) {
    pass += 1;
    console.log(`  PASS ${name}`);
  } else {
    fail += 1;
    console.log(`  FAIL ${name}`);
    if (detail) console.log(`       → ${detail}`);
  }
}

// ── Characters a terminal acts on ─────────────────────────────
const BS = String.fromCharCode(92); // a backslash
const ESC = String.fromCharCode(0x1b);
const CSI_C1 = String.fromCharCode(0x9b); // starts a control sequence like ESC [
const RLO = String.fromCharCode(0x202e); // right-to-left override
const LS = String.fromCharCode(0x2028); // line separator

/** The JSON escape for a code point, as text: backslash, u, four hex digits. */
const jsonEscape = (code) => `${BS}u${code.toString(16).padStart(4, '0')}`;

// A decimal a double cannot hold. It must print with every digit.
const LONG_OPERAND = '0.1234567890123456789012345678901234';

// ── Fixtures ───────────────────────────────────────────────────
// Written as text, so the long decimal reaches the wire as written.

const envelope = (data) => `{"result":"SUCCESS","data":${data},"meta":null,"errorCode":null,"message":null}`;

// The SET_FACT value holds ESC [2J (clear screen), the C1 CSI, a right-to-left override and a
// line separator, each written as a JSON escape so the response itself is valid JSON.
const HOSTILE_VALUE = `gold${jsonEscape(0x1b)}[2J${jsonEscape(0x9b)}31m${jsonEscape(0x202e)}${jsonEscape(0x2028)}end`;

const SUMMARY = `{
    "totalRecords": 120,
    "processedRecords": 120,
    "errorRecords": 0,
    "matchedRecords": 81,
    "executionTimeMs": 482,
    "matchRate": 67.5
  }`;

const detail = ({
  distribution,
  decisionChanges,
  summary = SUMMARY,
  policyImpact = 'null',
  ruleStats = '[]',
  status = 'COMPLETED',
  baselineFactIssues = 'null',
  errorCode = 'null',
  errorMessage = 'null',
}) => envelope(`{
  "simulationId": "sim-decisions",
  "policyGroupId": "grp-1",
  "policyGroupName": "Payouts",
  "targetVersionName": "v3",
  "baselineVersionName": ${decisionChanges === 'null' ? 'null' : '"v2"'},
  "status": "${status}",
  "progress": 100,
  "summary": ${summary},
  "metricSummary": {
    "targetVariable": "payout_amount",
    "aggregationType": "SUM",
    "baselineValue": 100,
    "simulatedValue": 140,
    "delta": 40,
    "deltaPercentage": 40.0,
    "distribution": ${distribution}
  },
  "policyImpact": ${policyImpact},
  "decisionChanges": ${decisionChanges},
  "baselineFactIssues": ${baselineFactIssues},
  "ruleStats": ${ruleStats},
  "sampleErrors": [],
  "errorCode": ${errorCode},
  "errorMessage": ${errorMessage},
  "note": null,
  "createdAt": "2026-01-05T10:00:00Z",
  "completedAt": "2026-01-05T10:04:48Z"
}`);

const DISTRIBUTION = `{
  "changedRecords": 52,
  "increasedRecords": 40,
  "decreasedRecords": 12,
  "largestIncrease": 9,
  "largestDecrease": -3,
  "measuredRecords": 50
}`;

const CHANGES = `{
  "changedRecords": 37,
  "effects": [
    {
      "action": {
        "type": "MUTATE_FACT",
        "parameters": { "targetVar": "payout_amount", "method": "PERCENTAGE", "operator": "ADD", "operand": ${LONG_OPERAND} }
      },
      "direction": "ADDED",
      "recordCount": 37
    },
    {
      "action": {
        "type": "SET_FACT",
        "parameters": { "targetVar": "tier", "value": "${HOSTILE_VALUE}" }
      },
      "direction": "REMOVED",
      "recordCount": 12
    }
  ]
}`;

// The execution time and every count in the table that is not a metric value have four or more
// digits, so each one shows its thousands separator.
const LARGE_COUNTS = {
  summary: `{
    "totalRecords": 12345,
    "processedRecords": 12345,
    "errorRecords": 0,
    "matchedRecords": 10234,
    "executionTimeMs": 4821,
    "matchRate": 82.9
  }`,
  distribution: `{
    "changedRecords": 5210,
    "increasedRecords": 4100,
    "decreasedRecords": 1110,
    "largestIncrease": 9,
    "largestDecrease": -3,
    "measuredRecords": 5002
  }`,
  policyImpact: `{
    "policyVersionId": "ver-3",
    "comparison": {
      "baselineVersionId": "ver-2",
      "difference": { "matchedCountDelta": -1234, "matchedRateDelta": -10.5, "metricValueDelta": 40 }
    }
  }`,
  decisionChanges: `{
    "changedRecords": 3700,
    "effects": [
      {
        "action": { "type": "SET_FACT", "parameters": { "targetVar": "tier", "value": "gold" } },
        "direction": "ADDED",
        "recordCount": 3456
      }
    ]
  }`,
  ruleStats: `[
    { "ruleId": "rule-1", "ruleName": "VIP Payout", "matchedCount": 2468, "metricValue": 100 }
  ]`,
};

// A fact key that holds ESC [2J, and a line feed followed by a line that looks like the view's own.
const HOSTILE_KEY = `ref${jsonEscape(0x1b)}[2J${BS}nDecisions Changed: 9`;
const HOSTILE_REASON = `Divide${jsonEscape(0x1b)}[2J${jsonEscape(0x202e)} failed.${BS}nStatus:     COMPLETED`;

const FIXTURES = {
  'with-changes': detail({
    distribution: DISTRIBUTION,
    decisionChanges: CHANGES,
    baselineFactIssues: '{ "affectedRecords": 0, "factKeys": [] }',
  }),
  'one-record': detail({
    distribution: DISTRIBUTION,
    decisionChanges: '{ "changedRecords": 0, "effects": [] }',
    baselineFactIssues: '{ "affectedRecords": 1, "factKeys": ["couponCode"] }',
  }),
  'many-records': detail({
    distribution: DISTRIBUTION,
    decisionChanges: CHANGES,
    baselineFactIssues: `{ "affectedRecords": 3400, "factKeys": ["couponCode", "${HOSTILE_KEY}"] }`,
  }),
  failed: detail({
    distribution: 'null',
    decisionChanges: 'null',
    status: 'FAILED',
    errorCode: '"ACT-023"',
    errorMessage: `"${HOSTILE_REASON}"`,
  }),
  'large-counts': detail(LARGE_COUNTS),
  'no-effects': detail({
    distribution: DISTRIBUTION,
    decisionChanges: '{ "changedRecords": 0, "effects": [] }',
  }),
  'no-baseline': detail({ distribution: 'null', decisionChanges: 'null' }),
};

// ── Stub server ────────────────────────────────────────────────

const server = createServer((req, res) => {
  const id = decodeURIComponent((req.url ?? '').split('?')[0].split('/').pop() ?? '');
  const body = FIXTURES[id];
  if (!body) {
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end('{"result":"ERROR","data":null,"errorCode":"NOT_FOUND","message":"no fixture"}');
    return;
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(body);
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const baseUrl = `http://127.0.0.1:${port}/`;

// Async on purpose: the stub server runs in this process, so a blocking spawn would
// deadlock — the child's request could never be answered.
function run(id, format, env = process.env) {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [CLI, '--format', format, '--api-key', 'test-key', '--base-url', baseUrl,
       'analytics', 'simulation', 'status', '--id', id],
      { stdio: ['ignore', 'pipe', 'pipe'], env },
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

// Returns the default locale of a Node process started with `env`. The test checks that it is German,
// where a count written in the machine's locale differs from one written for en-US.
function childLocale(env) {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      ['--input-type=module', '-e', 'console.log(new Intl.NumberFormat().resolvedOptions().locale)'],
      { stdio: ['ignore', 'pipe', 'ignore'], env },
    );
    let stdout = '';
    child.stdout.setEncoding('utf-8');
    child.stdout.on('data', (c) => (stdout += c));
    child.on('close', () => resolve(stdout.trim()));
  });
}

// ── Tests ──────────────────────────────────────────────────────

if (!existsSync(CLI)) {
  console.error(`ERROR: ${CLI} not found — run "pnpm build" first.`);
  server.close();
  process.exit(1);
}

console.log(`\n  stub: ${baseUrl}\n`);

// 1. A compared baseline: the distribution and the decision changes both print.
{
  const r = await run('with-changes', 'table');
  const out = r.stdout ?? '';
  check('table: exits 0', r.status === 0, `status ${r.status} — ${r.stderr?.trim()}`);
  check('table: the metric count is named for the metric', out.includes('Metric Values Changed: 52'), out);
  check('table: no bare "Changed:" label is left', !/^Changed:/m.test(out), out);
  check('table: decision changes section prints', out.includes('── Decision Changes ──'), out);
  check('table: decisions changed count', out.includes('Decisions Changed: 37'), out);
  check('table: ADDED reads as Added', out.includes('Added'), out);
  check('table: REMOVED reads as Removed', out.includes('Removed'), out);
  check('table: action types print', out.includes('MUTATE_FACT') && out.includes('SET_FACT'), out);
  check('table: parameters print as JSON', out.includes('"targetVar":"payout_amount"'), out);
  check('table: a long decimal keeps every digit', out.includes(LONG_OPERAND), out);
  check(
    'table: no preserved number leaked as an object',
    !out.includes('[object Object]') && !out.includes('isLosslessNumber'),
    out,
  );
}

// 2. A user-written parameter cannot drive the terminal or carry a raw text-direction control.
{
  const r = await run('with-changes', 'table');
  const out = r.stdout ?? '';
  check('escape: no raw ESC [2J', !out.includes(`${ESC}[2J`), JSON.stringify(out));
  check('escape: no raw C1 CSI', !out.includes(CSI_C1), JSON.stringify(out));
  check('escape: no raw right-to-left override', !out.includes(RLO), JSON.stringify(out));
  check('escape: no raw line separator', !out.includes(LS), JSON.stringify(out));
  check(
    'escape: each one prints as its JSON escape',
    [0x1b, 0x9b, 0x202e, 0x2028].every((code) => out.includes(jsonEscape(code))),
    JSON.stringify(out),
  );
}

// 3. Decision changes with no effect rows still say so.
{
  const r = await run('no-effects', 'table');
  const out = r.stdout ?? '';
  check('no effects: exits 0', r.status === 0, `status ${r.status} — ${r.stderr?.trim()}`);
  check('no effects: count prints', out.includes('Decisions Changed: 0'), out);
  check('no effects: says no effect changed', out.includes('No effects changed.'), out);
}

// 4. No baseline: both sections are left out rather than printed empty.
{
  const r = await run('no-baseline', 'table');
  const out = r.stdout ?? '';
  check('no baseline: exits 0', r.status === 0, `status ${r.status} — ${r.stderr?.trim()}`);
  check('no baseline: no distribution section', !out.includes('── Distribution ──'), out);
  check('no baseline: no decision changes section', !out.includes('── Decision Changes ──'), out);
}

// 5. Records that lack a fact that only the baseline reads: how many there are, and which facts.
{
  const note = (records, keys) =>
    `In ${records}, a fact that only the baseline version reads is missing or has the wrong type. ` +
    'The comparison may be inaccurate, so run the simulation again with data that has valid values ' +
    `for these facts: ${keys}`;
  const lines = async (id) => (await run(id, 'table')).stdout.split('\n');

  const one = await lines('one-record');
  check('baseline facts: one record', one.includes(note('1 record', 'couponCode')), one.join('\n'));

  const many = await lines('many-records');
  const keys = `couponCode, ref${jsonEscape(0x1b)}[2J${jsonEscape(0x0a)}Decisions Changed: 9`;
  check(
    'baseline facts: several records, and a key that cannot drive the terminal or start a line',
    many.includes(note('3,400 records', keys)) &&
      many.filter((l) => l.startsWith('Decisions Changed:')).length === 1,
    JSON.stringify(many),
  );

  // 0 records, and a simulation that has no count.
  for (const id of ['with-changes', 'no-effects', 'no-baseline']) {
    const none = await lines(id);
    check(
      `baseline facts: no note (${id})`,
      none.includes('Status:     COMPLETED') && !none.some((l) => l.includes('baseline version reads')),
      none.join('\n'),
    );
  }
}

// 6. A failed simulation: the error code and the reason, on one line.
{
  const out = (await run('failed', 'table')).stdout;
  const lines = out.split('\n');
  check(
    'failed: the code and the reason print on one line, with their escapes',
    lines.includes('Status:     FAILED') &&
      lines.includes(
        `Error:      ACT-023 Divide${jsonEscape(0x1b)}[2J${jsonEscape(0x202e)} failed.${jsonEscape(0x0a)}Status:     COMPLETED`,
      ) &&
      lines.filter((l) => l.startsWith('Status:')).length === 1,
    JSON.stringify(out),
  );
  const completed = (await run('with-changes', 'table')).stdout;
  check('completed: no error line', !/^Error:/m.test(completed), completed);
}

// 7. Default JSON output carries decisionChanges with the long decimal intact.
{
  const r = await run('with-changes', 'json');
  const out = r.stdout ?? '';
  check('json: exits 0', r.status === 0, `status ${r.status} — ${r.stderr?.trim()}`);
  check('json: decisionChanges is in the output', out.includes('"decisionChanges"'), out);
  check('json: the long decimal round-trips', out.includes(LONG_OPERAND), out);
}

// 8. The execution time and every count that is not a metric value are written with the same
//    thousands separator whatever the machine's locale is.
{
  const german = { ...process.env, LANG: 'de_DE.UTF-8', LC_ALL: 'de_DE.UTF-8' };
  const locale = await childLocale(german);
  check('locale: the child runs in German', locale === 'de-DE', `locale ${locale}`);
  const r = await run('large-counts', 'table', german);
  const out = r.stdout ?? '';
  check('locale: exits 0', r.status === 0, `status ${r.status} — ${r.stderr?.trim()}`);
  for (const line of [
    'Records:    12,345',
    'Matched:    10,234',
    'Time:       4,821ms',
    'Metric Values Changed: 5,210',
    'Increased:             4,100',
    'Decreased:             1,110',
    'Measured:              5,002',
    'Matched Δ:  -1,234',
    'Decisions Changed: 3,700',
  ]) {
    check(`locale: prints "${line}"`, out.includes(line), out);
  }
  check('locale: the effect row prints 3,456 records', out.includes('3,456'), out);
  check('locale: the rule stat prints 2,468 matches', out.includes('2,468'), out);
  check('locale: no count is written with a dot', !/\d\.\d{3}(?!\d)/.test(out), out);
}

server.close();

console.log(`\n  ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
