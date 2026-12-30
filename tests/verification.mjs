#!/usr/bin/env node
// ---------------------------------------------------------------
// LexQ CLI: Verification and Deploy Gate Test
// ---------------------------------------------------------------
//
// A check of a verification can find nothing, find something, stay undecided, or not have run, and
// its result can be too long to return. This test checks that the output tells these apart:
//
// - `lexq verify status --format table` prints every check: what it found, "None", or that it did
//   not run. Text that users wrote (names, fact keys, values, a reason) cannot drive the terminal
//   or pass for a line of the view.
// - `lexq verify list --format table` counts the findings and the undecided results together.
// - lexq_verify_status leaves the rule pairs out of an answer longer than the export tools return, or
//   the whole report if that is not enough, and says so in a second text block.
//
// It also checks the request that each verification tool and each verification command except
// `export` sends, and those of `lexq deploy gate` and lexq_deploy_gate, and that these commands
// print the whole answer as JSON. A refused request has to exit with 1, or a script goes on after it.
//
// The commands talk to a stub on 127.0.0.1 with an empty HOME, and the tools are called through an
// in-memory client with a stub in place of the API. The control characters are built with
// String.fromCharCode, so this file holds none of them.
//
// Usage:
//   pnpm build && node tests/verification.mjs
// ---------------------------------------------------------------

import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { LosslessNumber, parse, stringify } from 'lossless-json';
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
const VERSION = '00000000-0000-4000-8000-000000000002';
const VERIFICATION = '00000000-0000-4000-8000-000000000003';

const show = (value) => JSON.stringify(value).slice(0, 600);

const ESC = String.fromCharCode(0x1b);
const CSI_C1 = String.fromCharCode(0x9b); // starts a control sequence like ESC [
const RLO = String.fromCharCode(0x202e); // right-to-left override

// -- Fixtures ----------------------------------------------------

const NOTHING_FOUND = {
  inputBlockReason: null,
  gapOutcome: 'NO_GAP',
  ruleCount: 2,
  unreachableRuleCount: 0,
  conflictCount: 0,
  unknownCount: 0,
  alwaysLosingRuleCount: 0,
};
const RULES = [
  { ruleId: 'rule-1', ruleName: 'Weekend sale', reach: 'REACHABLE', unknownReason: null },
  { ruleId: 'rule-2', ruleName: 'Member sale', reach: 'REACHABLE', unknownReason: null },
];
const NO_GAP = {
  outcome: 'NO_GAP',
  witness: null,
  witnessOmitted: false,
  nullFields: [],
  unknownReason: null,
};
const EMPTY_REPORT = {
  inputBlock: null,
  gap: NO_GAP,
  rules: RULES,
  conflicts: [],
  alwaysLosingRules: [],
};

/** A completed verification without findings, with the given fields changed. */
const verification = ({ summary, report, ...fields } = {}) => ({
  verificationId: VERIFICATION,
  status: 'COMPLETED',
  groupId: GROUP,
  groupName: 'Discounts',
  versionId: VERSION,
  versionName: 'v3',
  snapshotHash: 'hash',
  createdAt: '2026-12-01T09:00:00Z',
  startedAt: '2026-12-01T09:00:01Z',
  completedAt: '2026-12-01T09:00:02Z',
  acknowledgedByName: null,
  acknowledgedAt: null,
  verifierVersion: '1',
  limits: {
    memoryMegabytes: 1,
    checkTimeoutMillis: 1,
    checkResourceLimit: 1,
    jobTimeoutMillis: 1,
  },
  errorCode: null,
  errorMessage: null,
  acknowledgedReason: null,
  acknowledgedBy: null,
  ...fields,
  summary: summary === null ? null : { ...NOTHING_FOUND, ...summary },
  report: report === null ? null : { ...EMPTY_REPORT, ...report },
});

/** A completed verification of a version that accepts no input: no check ran. */
const blocked = (inputBlock, summary, report) =>
  verification({
    summary: { inputBlockReason: inputBlock.reason, gapOutcome: null, ruleCount: 0, ...summary },
    report: { inputBlock, gap: null, rules: [], ...report },
  });

// Text that drives a terminal, and a second line that looks like a line of the view.
const FORGED = 'Result:       No findings';
const HOSTILE = `a${ESC}[2J${CSI_C1}31m${RLO}b\n${FORGED}`;
// What is printed for it: its first line, the whole text on one line, and the text inside JSON.
const ESCAPED_START = 'a\\u001b[2J\\u009b31m\\u202eb';
const ESCAPED = `${ESCAPED_START}\\u000a${FORGED}`;
const ESCAPED_IN_JSON = `${ESCAPED_START}\\n${FORGED}`;

/** The name of an acknowledgement made with an API key. */
const KEY_NAME = 'API Key lexq_us_...ab12 (Kim)';

/** What the stub answers for each ID that a command asks for. */
const VERIFICATIONS = {
  clean: verification(),
  findings: verification({
    summary: {
      gapOutcome: 'VALUE_GAP',
      ruleCount: 4,
      unreachableRuleCount: 1,
      conflictCount: 1,
      unknownCount: 2,
      alwaysLosingRuleCount: 1,
    },
    report: {
      gap: { ...NO_GAP, outcome: 'VALUE_GAP', witness: { amount: 35, tier: 'GUEST' } },
      rules: [
        ...RULES,
        { ruleId: 'rule-3', ruleName: 'Never sale', reach: 'UNREACHABLE', unknownReason: null },
        { ruleId: 'rule-4', ruleName: 'Late sale', reach: 'UNKNOWN', unknownReason: 'CHECK_TIMEOUT' },
      ],
      conflicts: [
        {
          firstRuleId: 'rule-1',
          secondRuleId: 'rule-2',
          keys: ['price', 'label'],
          witness: null,
          witnessOmitted: true,
          unknownReason: null,
        },
        {
          firstRuleId: 'rule-2',
          secondRuleId: 'rule-4',
          keys: ['price'],
          witness: null,
          witnessOmitted: false,
          unknownReason: 'SOLVER_ERROR',
        },
      ],
      alwaysLosingRules: [{ ruleId: 'rule-2', mutexGroup: 'best-sale', unknownReason: null }],
    },
  }),
  // Rules can share a name.
  'same-name': verification({
    summary: {
      ruleCount: 4,
      unreachableRuleCount: 1,
      conflictCount: 2,
      alwaysLosingRuleCount: 1,
    },
    report: {
      rules: [
        RULES[0],
        { ruleId: 'sale-one-id', ruleName: 'Sale', reach: 'REACHABLE', unknownReason: null },
        { ruleId: 'sale-two-id', ruleName: 'Sale', reach: 'REACHABLE', unknownReason: null },
        { ruleId: 'sale-six-id', ruleName: 'Sale', reach: 'UNREACHABLE', unknownReason: null },
      ],
      conflicts: [
        ['rule-1', 'sale-one-id'],
        ['sale-one-id', 'sale-two-id'],
      ].map(([firstRuleId, secondRuleId]) => ({
        firstRuleId,
        secondRuleId,
        keys: ['price'],
        witness: { amount: 1 },
        witnessOmitted: false,
        unknownReason: null,
      })),
      alwaysLosingRules: [{ ruleId: 'sale-two-id', mutexGroup: 'best-sale', unknownReason: null }],
    },
  }),
  'null-gap': verification({
    summary: { gapOutcome: 'NULL_GAP' },
    report: { gap: { ...NO_GAP, outcome: 'NULL_GAP', nullFields: ['amount', 'tier'] } },
  }),
  // The gap was found, but not every fact was checked: the server counts both.
  'null-gap-incomplete': verification({
    summary: { gapOutcome: 'NULL_GAP', unknownCount: 1 },
    report: {
      gap: {
        ...NO_GAP,
        outcome: 'NULL_GAP',
        nullFields: ['amount'],
        unknownReason: 'CHECK_TIMEOUT',
      },
    },
  }),
  'null-gap-none-found': verification({
    summary: { gapOutcome: 'NULL_GAP', unknownCount: 1 },
    report: { gap: { ...NO_GAP, outcome: 'NULL_GAP', unknownReason: 'CHECK_TIMEOUT' } },
  }),
  'kind-gap': verification({
    summary: { gapOutcome: 'KIND_GAP', conflictCount: 1 },
    report: {
      gap: { ...NO_GAP, outcome: 'KIND_GAP', witnessOmitted: true },
      conflicts: [
        {
          firstRuleId: 'rule-1',
          secondRuleId: 'rule-2',
          keys: ['price'],
          witness: { amount: new LosslessNumber('12345678901234567890.10') },
          witnessOmitted: false,
          unknownReason: null,
        },
      ],
    },
  }),
  undecided: verification({
    summary: { gapOutcome: 'UNKNOWN', unknownCount: 2 },
    report: {
      gap: { ...NO_GAP, outcome: 'UNKNOWN', unknownReason: 'JOB_DEADLINE' },
      alwaysLosingRules: [
        { ruleId: 'rule-2', mutexGroup: 'best-sale', unknownReason: 'MEMORY_LIMIT' },
      ],
    },
  }),
  'before-the-check': verification({
    summary: { alwaysLosingRuleCount: null },
    report: { alwaysLosingRules: null },
  }),
  'reserved-key': blocked({
    reason: 'RESERVED_KEY_REQUIRED',
    key: HOSTILE,
    ruleId: null,
    ruleName: null,
  }),
  malformed: blocked({
    reason: 'MALFORMED_CONDITION',
    key: null,
    ruleId: 'rule-1',
    ruleName: HOSTILE,
  }),
  // Completed before a report had the rule's name and the check for rules that always lose.
  'malformed-unnamed': blocked(
    { reason: 'MALFORMED_CONDITION', key: null, ruleId: 'rule-1', ruleName: null },
    { alwaysLosingRuleCount: null },
    { alwaysLosingRules: null },
  ),
  failed: verification({
    status: 'FAILED',
    summary: null,
    report: null,
    errorCode: 'C-004',
    errorMessage: HOSTILE,
  }),
  acknowledged: verification({
    summary: { gapOutcome: 'NULL_GAP', unreachableRuleCount: 1 },
    acknowledgedAt: '2026-12-02T09:00:00Z',
    acknowledgedByName: HOSTILE,
    acknowledgedReason: `On purpose.\n${HOSTILE}`,
    groupName: HOSTILE,
    versionName: HOSTILE,
    report: {
      gap: {
        ...NO_GAP,
        outcome: 'NULL_GAP',
        witness: { [HOSTILE]: null, note: HOSTILE },
        nullFields: [HOSTILE],
      },
      rules: [
        { ruleId: 'rule-1', ruleName: HOSTILE, reach: 'UNREACHABLE', unknownReason: null },
      ],
    },
  }),
  'acknowledged-with-key': verification({
    summary: { conflictCount: 1 },
    acknowledgedAt: '2026-12-02T09:00:00Z',
    acknowledgedByName: KEY_NAME,
    acknowledgedReason: 'On purpose',
  }),
};

const GATE = {
  enabled: true,
  snapshotHash: 'hash',
  missing: ['SIMULATION'],
  unresolvedVerificationId: null,
};

// -- Commands ----------------------------------------------------

/** Every request the stub received, and the data in its last answer. */
const received = [];
let answered;
/** When set, the stub refuses every request with this HTTP status and error code. */
let refusal = null;
const stub = createServer((req, res) => {
  const url = new URL(req.url, 'http://stub');
  const path = url.pathname.replace('/api/v1/partners/', '');
  let body = '';
  req.setEncoding('utf-8').on('data', (chunk) => (body += chunk));
  req.on('end', () => {
    received.push({
      request: `${req.method} ${path}`,
      params: Object.fromEntries(url.searchParams),
      body: body === '' ? undefined : JSON.parse(body),
    });
    if (refusal) {
      const { status, errorCode } = refusal;
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ result: 'ERROR', data: null, meta: null, errorCode, message: 'Refused' }));
      return;
    }
    let data = { verificationId: VERIFICATION };
    if (path.endsWith('/deploy-gate')) data = GATE;
    else if (req.method === 'GET' && path === 'verifications') {
      const content = Object.values(VERIFICATIONS);
      data = { content, totalElements: content.length, totalPages: 1, pageNo: 0, pageSize: 20 };
    } else if (req.method === 'GET') data = VERIFICATIONS[path.replace('verifications/', '')];
    answered = data;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(stringify({ result: 'SUCCESS', data }));
  });
});
await new Promise((resolve) => stub.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${stub.address().port}/api/v1/partners`;
const home = mkdtempSync(join(tmpdir(), 'lexq-cli-verification-test-'));

// Async on purpose: the stub runs in this process, so a blocking spawn would never be answered.
function lexq(...args) {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [CLI, '--no-color', '--api-key', 'test-key', '--base-url', baseUrl, ...args],
      { env: { PATH: process.env.PATH, HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf-8').on('data', (chunk) => (stdout += chunk));
    child.stderr.setEncoding('utf-8').on('data', (chunk) => (stderr += chunk));
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

console.log('\n  Requests and JSON output of the commands\n');

for (const { args, request, params = {}, body } of [
  {
    args: ['verify', 'start', '--version-id', VERSION],
    request: 'POST verifications',
    body: { versionId: VERSION },
  },
  {
    args: ['verify', 'status', '--id', 'findings'],
    request: 'GET verifications/findings',
  },
  {
    args: ['verify', 'list'],
    request: 'GET verifications',
    params: { page: '0', size: '20' },
  },
  {
    args: ['verify', 'list', '--version-id', VERSION, '--page', '1', '--size', '5'],
    request: 'GET verifications',
    params: { page: '1', size: '5', versionId: VERSION },
  },
  {
    args: ['verify', 'acknowledge', '--id', VERIFICATION, '--reason', 'On purpose', '--force'],
    request: `POST verifications/${VERIFICATION}/acknowledgement`,
    body: { reason: 'On purpose' },
  },
  {
    args: ['deploy', 'gate', '--group-id', GROUP, '--version-id', VERSION],
    request: `GET policy-groups/${GROUP}/versions/${VERSION}/deploy-gate`,
  },
]) {
  received.length = 0;
  const r = await lexq(...args);
  check(
    `${args.filter((arg) => !/^[0-9]/.test(arg)).join(' ')} sends ${request.split(' ')[0]} and prints the answer`,
    r.status === 0 &&
      isDeepStrictEqual(received, [{ request, params, body }]) &&
      isDeepStrictEqual(parse(r.stdout), parse(stringify(answered))),
    `status ${r.status}, stderr ${r.stderr.trim()}, sent ${show(received)}, printed ${show(r.stdout)}`,
  );
}

console.log('\n  Refused requests\n');

for (const { args, ...refused } of [
  { args: ['verify', 'start', '--version-id', VERSION], status: 400, errorCode: 'P-007' },
  { args: ['verify', 'status', '--id', VERIFICATION], status: 404, errorCode: 'AN-046' },
  { args: ['verify', 'list'], status: 403, errorCode: 'A-002' },
  {
    args: ['verify', 'acknowledge', '--id', VERIFICATION, '--reason', 'On purpose', '--force'],
    status: 400,
    errorCode: 'AN-055',
  },
  { args: ['verify', 'export', '--id', VERIFICATION], status: 400, errorCode: 'AN-049' },
  {
    args: ['deploy', 'gate', '--group-id', GROUP, '--version-id', VERSION],
    status: 404,
    errorCode: 'P-002',
  },
]) {
  refusal = refused;
  const r = await lexq(...args);
  check(
    `${args.slice(0, 2).join(' ')} exits with 1 and prints only the error, on stderr`,
    r.status === 1 &&
      r.stdout === '' &&
      isDeepStrictEqual(JSON.parse(r.stderr), { ...refused, message: 'Refused' }),
    `status ${r.status}, stdout ${show(r.stdout)}, stderr ${show(r.stderr)}`,
  );
}
refusal = null;

console.log('\n  verify status --format table\n');

const GAP = 'Inputs that match no rule';
const REACH = 'Rules that no input can match';
const CONFLICTS = 'Rule pairs whose order may change the result';
const LOSING = 'Rules that match but never fire';

/** The table view of a verification: the lines above the first heading, and the text under each. */
async function view(id) {
  const r = await lexq('--format', 'table', 'verify', 'status', '--id', id);
  if (r.status !== 0) check(`the view of ${id} exits 0`, false, r.stderr);
  const [head, ...sections] = r.stdout.split('\n── ');
  const under = Object.fromEntries(sections.map((text) => text.trim().split(' ──\n')));
  return { ...r, head: head.split('\n'), under };
}

/** Whether `text` has a line, or a row of a table, that holds every one of `words`. */
const lineWith = (text, ...words) =>
  (text ?? '').split('\n').some((line) => words.every((word) => line.includes(word)));

/** The lines that give the result: one for a completed verification, none for any other. */
const resultLines = (stdout) => stdout.split('\n').filter((line) => line.startsWith('Result:'));

/** The lines that a gap or a rule pair prints. */
const fields = (item) =>
  Object.entries(item)
    .map(([label, value]) => `${label}:`.padEnd(14) + value)
    .join('\n');

{
  const { stdout, head, under } = await view('clean');
  check(
    'without findings, every check says None',
    head.includes('Rules:        2') &&
      head.includes('Result:       No findings') &&
      isDeepStrictEqual(under, {
        [GAP]: 'None',
        [REACH]: 'None',
        [CONFLICTS]: 'None',
        [LOSING]: 'None',
      }),
    stdout,
  );
}
{
  const { stdout, head, under } = await view('findings');
  // One gap, one unreachable rule, one pair, one rule that always loses, and two undecided results.
  check('the findings and the undecided results are counted', head.includes('Result:       6 to review'), stdout);
  check(
    'a gap prints its outcome and the input found',
    under[GAP] === fields({ Outcome: 'VALUE_GAP', Example: '{"amount":35,"tier":"GUEST"}' }),
    stdout,
  );
  check(
    'only the rules that no input matches, and the undecided ones, are listed',
    lineWith(under[REACH], 'Never sale', '–') &&
      lineWith(under[REACH], 'Late sale', 'CHECK_TIMEOUT') &&
      !under[REACH].includes('Weekend sale'),
    stdout,
  );
  const [found, undecided, ...others] = under[CONFLICTS].split('\n\n');
  check(
    'a pair prints the rule that runs first, the facts, and that its input was left out',
    found ===
      fields({
        First: 'Weekend sale',
        Then: 'Member sale',
        Facts: 'price, label',
        Example: '(left out)',
      }) && others.length === 0,
    stdout,
  );
  check(
    'an undecided pair prints its reason, and no input',
    undecided ===
      fields({
        First: 'Member sale',
        Then: 'Late sale',
        Facts: 'price',
        Undecided: 'SOLVER_ERROR',
      }),
    stdout,
  );
  check(
    'a rule that always loses prints its mutex group',
    lineWith(under[LOSING], 'Member sale', 'best-sale', '–'),
    stdout,
  );
}
{
  const { stdout, under } = await view('same-name');
  const pair = (First, Then) => fields({ First, Then, Facts: 'price', Example: '{"amount":1}' });
  check(
    'rules that share a name are told apart by their IDs',
    under[CONFLICTS] ===
      [
        pair('Weekend sale', 'Sale (sale-one)'),
        pair('Sale (sale-one)', 'Sale (sale-two)'),
      ].join('\n\n') &&
      lineWith(under[REACH], 'Sale (sale-six)') &&
      lineWith(under[LOSING], 'Sale (sale-two)', 'best-sale'),
    stdout,
  );
}
{
  const { stdout, head, under } = await view('null-gap');
  check(
    'a gap that needs a null prints the facts',
    head.includes('Result:       1 to review') &&
      under[GAP] === fields({ Outcome: 'NULL_GAP', 'Null facts': 'amount, tier' }),
    stdout,
  );
}
for (const [id, nullFacts] of [
  ['null-gap-incomplete', 'amount (may be incomplete: CHECK_TIMEOUT)'],
  ['null-gap-none-found', 'none found (may be incomplete: CHECK_TIMEOUT)'],
]) {
  const { stdout, head, under } = await view(id);
  check(
    `a gap that was found is not printed as undecided when its list of facts is (${id})`,
    head.includes('Result:       2 to review') &&
      under[GAP] === fields({ Outcome: 'NULL_GAP', 'Null facts': nullFacts }),
    stdout,
  );
}
{
  const { stdout, head, under } = await view('kind-gap');
  check(
    'a gap that needs another type is counted, and says that its input was left out',
    head.includes('Result:       2 to review') &&
      under[GAP] === fields({ Outcome: 'KIND_GAP', Example: '(left out)' }),
    stdout,
  );
  check(
    'a pair prints its input, with every digit of a long number',
    under[CONFLICTS] ===
      fields({
        First: 'Weekend sale',
        Then: 'Member sale',
        Facts: 'price',
        Example: '{"amount":12345678901234567890.10}',
      }),
    stdout,
  );
}
{
  const { stdout, head, under } = await view('undecided');
  check(
    'an undecided gap is counted once and prints its reason',
    head.includes('Result:       2 to review') &&
      under[GAP] === fields({ Outcome: 'UNKNOWN', Undecided: 'JOB_DEADLINE' }),
    stdout,
  );
  check(
    'an undecided rule that may always lose prints its reason',
    lineWith(under[LOSING], 'Member sale', 'best-sale', 'MEMORY_LIMIT'),
    stdout,
  );
}
{
  const { stdout, head, under } = await view('before-the-check');
  check(
    'a check that did not run is not printed as None',
    head.includes('Result:       Verify again') &&
      under[LOSING] === 'Not checked by this verification. Verify again to check it.' &&
      under[CONFLICTS] === 'None',
    stdout,
  );
}
for (const { id, reason, blocker } of [
  { id: 'reserved-key', reason: 'RESERVED_KEY_REQUIRED', blocker: `Fact: ${ESCAPED}` },
  { id: 'malformed', reason: 'MALFORMED_CONDITION', blocker: `Rule: ${ESCAPED}` },
  { id: 'malformed-unnamed', reason: 'MALFORMED_CONDITION', blocker: 'Rule: rule-1' },
]) {
  const { stdout, head, under } = await view(id);
  const why = `This version cannot accept any input: ${reason}`;
  check(
    `a version that accepts no input prints what blocks it, and no count or check (${id})`,
    head.includes('Result:       Accepts no input') &&
      !stdout.includes('Rules:') &&
      isDeepStrictEqual(head.slice(head.indexOf(why)), [why, blocker, '']) &&
      Object.keys(under).length === 0,
    show(stdout),
  );
}
{
  const { stdout, head, under } = await view('failed');
  check(
    'a failed verification prints its error code and reason, and no result',
    head.includes('Status:       FAILED') &&
      head.includes(`Error:        C-004 ${ESCAPED}`) &&
      resultLines(stdout).length === 0 &&
      Object.keys(under).length === 0,
    show(stdout),
  );
}
{
  const { stdout, head, under } = await view('acknowledged');
  check(
    'an acknowledged verification is not shown as one to review',
    head.includes('Result:       2 acknowledged') &&
      head.includes(`Acknowledged: ${ESCAPED}, 2026-12-02T09:00Z`),
    stdout,
  );
  check(
    'a line break in a name, a fact or the reason starts no line that passes for one of the view',
    isDeepStrictEqual(resultLines(stdout), ['Result:       2 acknowledged']) &&
      stdout.includes(
        ['Reason:       On purpose.', ESCAPED_START, FORGED].join('\n              '),
      ),
    show(stdout),
  );
  check(
    'control and direction characters print as escapes',
    ![ESC, CSI_C1, RLO].some((c) => stdout.includes(c)) &&
      head.includes(`Group:        ${ESCAPED}`) &&
      head.includes(`Version:      ${ESCAPED}`) &&
      under[GAP] ===
        fields({
          Outcome: 'NULL_GAP',
          'Null facts': ESCAPED,
          Example: `{"${ESCAPED_IN_JSON}":null,"note":"${ESCAPED_IN_JSON}"}`,
        }),
    show(stdout),
  );
}

console.log('\n  verify list --format table\n');
{
  const r = await lexq('--format', 'table', 'verify', 'list');
  const rows = r.stdout
    .split('\n')
    .filter((line) => line.includes(VERIFICATION.slice(0, 8)))
    .map((line) => line.split('│').map((cell) => cell.trim()));
  const results = rows.map((row) => row[5]);
  check(
    'the result column says what each verification came to',
    isDeepStrictEqual(results, [
      'No findings',
      '6 to review',
      '4 to review',
      '1 to review',
      '2 to review',
      '2 to review',
      '2 to review',
      '2 to review',
      'Verify again',
      'Accepts no input',
      'Accepts no input',
      'Accepts no input',
      '–',
      '2 acknowledged',
      '1 acknowledged',
    ]),
    `${show(results)} ${r.stderr.trim()}`,
  );
  const failed = rows.find((row) => row[5] === '–');
  check(
    'a row has its ID, group, version, status and time of creation, and the pages count from 1',
    isDeepStrictEqual(rows[1].slice(1, -1), [
      VERIFICATION.slice(0, 8),
      'Discounts',
      'v3',
      'COMPLETED',
      '6 to review',
      '–',
      '2026-12-01T09:00Z',
    ]) &&
      failed?.[4] === 'FAILED' &&
      r.stdout.includes(`\n${rows.length} total · page 1/1\n`),
    r.stdout,
  );
  // A name with a line break goes on in the next line of its cell.
  const people = rows.map((row) => row[6]).filter((name) => name !== '–');
  check(
    'the list says who acknowledged, with the owner of an API key',
    isDeepStrictEqual(people, [ESCAPED_START, KEY_NAME]),
    show(people),
  );
}

stub.close();
rmSync(home, { recursive: true, force: true });

// -- MCP tools ---------------------------------------------------

console.log('\n  MCP tools\n');

const { registerAllTools } = await import(TOOLS);

const calls = [];
let answer = { content: [{ type: 'text', text: '{}' }] };
const server = new McpServer({ name: 'verification-test', version: '0.0.0' });
registerAllTools(server, async (method, path, { params = {}, body } = {}) => {
  calls.push({ request: `${method} ${path}`, params, body });
  return answer;
});
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
const client = new Client({ name: 'verification-test', version: '0.0.0' });
await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

for (const { name, args, request, params = {}, body } of [
  {
    name: 'lexq_verify_start',
    args: { versionId: VERSION },
    request: 'POST verifications',
    body: { versionId: VERSION },
  },
  {
    name: 'lexq_verify_status',
    args: { verificationId: VERIFICATION },
    request: `GET verifications/${VERIFICATION}`,
  },
  {
    name: 'lexq_verify_list',
    args: {},
    request: 'GET verifications',
    params: { page: '0', size: '20' },
  },
  {
    name: 'lexq_verify_list',
    args: { versionId: VERSION, page: 1, size: 5 },
    request: 'GET verifications',
    params: { page: '1', size: '5', versionId: VERSION },
  },
  {
    name: 'lexq_verify_acknowledge',
    args: { verificationId: VERIFICATION, reason: 'On purpose' },
    request: `POST verifications/${VERIFICATION}/acknowledgement`,
    body: { reason: 'On purpose' },
  },
  {
    name: 'lexq_verify_export',
    args: { verificationId: VERIFICATION, format: 'csv' },
    request: `GET verifications/${VERIFICATION}/export`,
    params: { format: 'csv' },
  },
  {
    name: 'lexq_deploy_gate',
    args: { groupId: GROUP, versionId: VERSION },
    request: `GET policy-groups/${GROUP}/versions/${VERSION}/deploy-gate`,
  },
]) {
  calls.length = 0;
  const result = await client.callTool({ name, arguments: args });
  check(
    `${name} with ${Object.keys(args).join(', ') || 'no arguments'} sends ${request.split(' ')[0]}`,
    result.isError !== true && isDeepStrictEqual(calls, [{ request, params, body }]),
    `sent ${show(calls)}, got ${show(result)}`,
  );
}

{
  calls.length = 0;
  const result = await client.callTool({
    name: 'lexq_verify_acknowledge',
    arguments: { verificationId: VERIFICATION },
  });
  check(
    'lexq_verify_acknowledge refuses a call without a reason',
    result.isError === true && calls.length === 0,
    `sent ${show(calls)}, got ${show(result)}`,
  );
}

// -- A long result -------------------------------------------------

console.log('\n  A long result\n');

const { tools } = await client.listTools();
const stated = /An export longer than ([\d,]+) characters is refused\./.exec(
  tools.find((tool) => tool.name === 'lexq_verify_export')?.description ?? '',
)?.[1];
const LIMIT = Number((stated ?? '').replaceAll(',', ''));
if (!Number.isInteger(LIMIT) || LIMIT <= 0) {
  console.error(`\n  ${RED}No limit to test against: ${stated}${NC}\n`);
  process.exit(1);
}
const count = (n) => n.toLocaleString('en-US');

/** The JSON of an answer with a gap and a rule pair, each with an input of its own. */
const answerWith = (gapNote, pairNote) =>
  stringify(
    verification({
      summary: { gapOutcome: 'VALUE_GAP', conflictCount: 1 },
      report: {
        gap: {
          ...NO_GAP,
          outcome: 'VALUE_GAP',
          witness: { amount: new LosslessNumber('12345678901234567890.10'), note: gapNote },
        },
        conflicts: [
          {
            firstRuleId: 'rule-1',
            secondRuleId: 'rule-2',
            keys: ['price'],
            witness: { note: pairNote },
            witnessOmitted: false,
            unknownReason: null,
          },
        ],
      },
    }),
    null,
    2,
  );

/** What is left of an answer without its rule pairs, and without its report. */
function withoutPairs(text) {
  const answer = parse(text);
  delete answer.report.conflicts;
  return stringify(answer, null, 2);
}
function withoutReport(text) {
  const answer = parse(text);
  delete answer.report;
  return stringify(answer, null, 2);
}

/** An answer of `length` characters, most of them in the input of its rule pair. */
const longPair = (length) => answerWith('', '#'.repeat(length - answerWith('', '').length));
/** An answer with `length` characters outside its rule pairs. */
const longGap = (length) =>
  answerWith('#'.repeat(length - withoutPairs(answerWith('', '')).length), '');

const readStatus = () =>
  client.callTool({ name: 'lexq_verify_status', arguments: { verificationId: VERIFICATION } });

{
  answer = { content: [{ type: 'text', text: longPair(LIMIT) }] };
  const result = await readStatus();
  check(
    `an answer of ${count(LIMIT)} characters comes back whole`,
    isDeepStrictEqual(result.content, answer.content),
    show(result),
  );
}
for (const { label, text, left, missing } of [
  {
    label: 'a longer one',
    text: longPair(LIMIT + 1),
    left: withoutPairs,
    missing: 'list of rule pairs (report.conflicts)',
  },
  {
    label: `one with ${count(LIMIT)} characters outside its rule pairs`,
    text: longGap(LIMIT),
    left: withoutPairs,
    missing: 'list of rule pairs (report.conflicts)',
  },
  {
    label: `one with ${count(LIMIT + 1)} characters outside its rule pairs`,
    text: longGap(LIMIT + 1),
    left: withoutReport,
    missing: 'report',
  },
]) {
  const warning = { type: 'text', text: 'meta: {}' };
  answer = { content: [{ type: 'text', text }, warning] };
  const result = await readStatus();
  const [first, note, ...others] = result.content;
  check(
    `${label} comes back without its ${missing}, and is not an error`,
    result.isError !== true && first.text === left(text),
    show(result),
  );
  check(
    'the next text block says what is missing, and where to read it',
    note?.text.startsWith(
      `The ${missing} is left out: with it, this answer is ${count(text.length)} characters`,
    ) &&
      note.text.includes('The counts in summary cover the whole report.') &&
      note.text.includes('https://console.lexq.io') &&
      note.text.includes(`lexq verify export --id ${VERIFICATION} --as json --output <file>`) &&
      note.text.includes('lexq_verify_export with format csv can be shorter'),
    show(note),
  );
  check('the other text blocks follow', isDeepStrictEqual(others, [warning]), show(others));
}
for (const [label, long] of [
  ['an error', { content: [{ type: 'text', text: longPair(LIMIT + 1) }], isError: true }],
  [
    'an answer without a report',
    { content: [{ type: 'text', text: JSON.stringify({ report: null, note: '#'.repeat(LIMIT) }) }] },
  ],
]) {
  answer = long;
  const result = await readStatus();
  check(
    `${label} comes back as it was, however long`,
    isDeepStrictEqual(result.content, long.content) && result.isError === long.isError,
    show(result),
  );
}
{
  answer = { content: [{ type: 'text', text: '#'.repeat(LIMIT + 1) }] };
  const [json, csv] = await Promise.all(
    ['json', 'csv'].map((format) =>
      client.callTool({
        name: 'lexq_verify_export',
        arguments: { verificationId: VERIFICATION, format },
      }),
    ),
  );
  const hint = 'CSV can be shorter';
  check(
    'only the refusal of a JSON export says that CSV can be shorter',
    json.isError === true &&
      json.content[0].text.includes(hint) &&
      csv.isError === true &&
      !csv.content[0].text.includes(hint),
    `${show(json)} ${show(csv)}`,
  );
}

await client.close();
await server.close();

console.log(`\n  ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
