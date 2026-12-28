#!/usr/bin/env node
// ---------------------------------------------------------------
// LexQ CLI: Prompts and Output Test
// ---------------------------------------------------------------
//
// A command that asks for confirmation read its answer from stdin even when stdin was not a
// terminal. With stdin closed it printed the question and exited 0 having done nothing, and with
// stdin left open it waited until stdin closed. In JSON output, a change that returns no data
// printed a line of text, and `replay cancel` printed `undefined`.
//
// This test runs the built CLI against a stub on 127.0.0.1 with an empty HOME, and checks that:
// - without a terminal, each command that asks refuses at once and sends nothing, unless it is
//   given --force, and `groups delete --dry-run` previews without asking
// - in JSON output, stdout holds one JSON document: the data, or {"message": ...}
// - `auth login` reads the key from a pipe, with or without a line feed, and refuses when stdin
//   has no line
//
// Usage:
//   pnpm build && node tests/prompts-and-output.mjs
// ---------------------------------------------------------------

import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../dist/index.js', import.meta.url));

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

if (!existsSync(CLI)) {
  console.error(`\n  ${RED}dist/index.js is missing: run pnpm build first${NC}\n`);
  process.exit(1);
}

const GROUP = '00000000-0000-4000-8000-000000000001';
const VERSION = '00000000-0000-4000-8000-000000000002';
const RULE = '00000000-0000-4000-8000-000000000003';
const FACT = '00000000-0000-4000-8000-000000000004';
const WEBHOOK = '00000000-0000-4000-8000-000000000005';
const SIMULATION = '00000000-0000-4000-8000-000000000006';
const JOB = '00000000-0000-4000-8000-000000000007';
const VERIFICATION = '00000000-0000-4000-8000-000000000008';

const NO_TERMINAL =
  'This command asks for confirmation, and there is no terminal to ask on. Pass --force to run it without asking.';

const SCHEDULE = { id: 'schedule-1', policyGroupId: GROUP, versionId: VERSION, versionNo: 3 };
const STARTED = { simulationId: SIMULATION, status: 'PENDING', progress: 0 };
const GROUP_DETAIL = { id: GROUP, name: 'test group' };
const APPLIED = { policyGroupId: GROUP };
const ACKNOWLEDGED = { verificationId: VERIFICATION, acknowledgedReason: 'test' };
const FILE = 'key,value\nage,25\n';

/** What the stub returns for a request: data, a file, or a success with no data. */
function reply(method, path) {
  if (method === 'GET' && path.endsWith('/unregistered-facts')) return { data: [] };
  if (method === 'POST' && path === `policy-groups/${GROUP}/schedule`) return { data: SCHEDULE };
  if (method === 'DELETE' && path === `policy-groups/${GROUP}/ab-test`) {
    return { data: GROUP_DETAIL };
  }
  if (method === 'POST' && path === 'domain-templates/ECOMMERCE/apply') return { data: APPLIED };
  if (method === 'POST' && path === 'analytics/simulations') return { data: STARTED };
  if (method === 'POST' && path === `verifications/${VERIFICATION}/acknowledgement`) {
    return { data: ACKNOWLEDGED };
  }
  if (path.endsWith('/export') || path.endsWith('/dataset-template')) return { file: FILE };
  return {};
}

/** Every request the stub received, as `METHOD path` without the API prefix. */
const received = [];
const stub = createServer((req, res) => {
  const path = new URL(req.url, 'http://stub').pathname.replace('/api/v1/partners/', '');
  received.push(`${req.method} ${path}`);
  req.resume();
  req.on('end', () => {
    const { data, file } = reply(req.method, path);
    if (file !== undefined) {
      res.writeHead(200, {
        'content-type': 'text/csv',
        'content-disposition': 'attachment; filename="export.csv"',
      });
      res.end(file);
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(data === undefined ? { result: 'SUCCESS' } : { result: 'SUCCESS', data }));
  });
});
await new Promise((resolve) => stub.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${stub.address().port}/api/v1/partners`;
const home = mkdtempSync(join(tmpdir(), 'lexq-cli-prompts-test-'));

/**
 * Runs the CLI. `stdin` is 'closed' (at its end from the start), 'open' (a pipe that is never
 * written to or closed), or text to pipe in and then close. A run still going after 10 seconds
 * is stopped and reported as hung.
 */
function run(args, { stdin = 'closed', auth = true } = {}) {
  const prefix = auth ? ['--api-key', 'test-key', '--base-url', baseUrl] : [];
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, '--no-color', ...prefix, ...args], {
      cwd: home,
      env: { PATH: process.env.PATH, HOME: home },
      stdio: [stdin === 'closed' ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let hung = false;
    child.stdout.setEncoding('utf-8');
    child.stderr.setEncoding('utf-8');
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    if (stdin !== 'closed' && stdin !== 'open') child.stdin.end(stdin);
    const timer = setTimeout(() => {
      hung = true;
      child.kill();
    }, 10_000);
    child.on('close', (status) => {
      clearTimeout(timer);
      child.stdin?.destroy();
      resolve({ status, stdout, stderr, hung });
    });
  });
}

/** `text` parsed as one JSON document, or undefined when it is not one. */
function json(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const show = (r) =>
  `status ${r.status}${r.hung ? ' (hung)' : ''}, stdout ${JSON.stringify(r.stdout.slice(0, 200))}, stderr ${JSON.stringify(r.stderr.slice(0, 200))}`;

/** The commands that ask before they change something, with the request each sends. */
const ASKING = [
  {
    args: ['groups', 'delete', '--id', GROUP],
    request: `DELETE policy-groups/${GROUP}`,
    prints: { message: `Group ${GROUP} deleted.` },
  },
  {
    args: ['groups', 'ab-test', 'stop', '--group-id', GROUP],
    request: `DELETE policy-groups/${GROUP}/ab-test`,
    prints: GROUP_DETAIL,
  },
  {
    args: ['versions', 'delete', '--group-id', GROUP, '--id', VERSION],
    request: `DELETE policy-groups/${GROUP}/versions/${VERSION}`,
    prints: { message: `Version ${VERSION} deleted.` },
  },
  {
    args: ['rules', 'delete', '--group-id', GROUP, '--version-id', VERSION, '--id', RULE],
    request: `DELETE policy-groups/${GROUP}/versions/${VERSION}/rules/${RULE}`,
    prints: { message: `Rule ${RULE} deleted.` },
  },
  {
    args: ['facts', 'delete', '--id', FACT],
    request: `DELETE schema/facts/${FACT}`,
    prints: { message: `Fact ${FACT} deleted.` },
  },
  {
    args: ['webhook-subscriptions', 'delete', '--id', WEBHOOK],
    request: `DELETE webhook-subscriptions/${WEBHOOK}`,
    prints: { message: `Webhook subscription ${WEBHOOK} deleted.` },
  },
  {
    args: ['domain-templates', 'apply', '--template', 'ECOMMERCE'],
    request: 'POST domain-templates/ECOMMERCE/apply',
    prints: APPLIED,
  },
  {
    args: ['deploy', 'rollback', '--group-id', GROUP, '--memo', 'test'],
    request: `POST policy-groups/${GROUP}/rollback`,
    prints: { message: `Group ${GROUP} rolled back.` },
  },
  {
    args: ['deploy', 'undeploy', '--group-id', GROUP, '--memo', 'test'],
    request: `POST policy-groups/${GROUP}/undeploy`,
    prints: { message: `Group ${GROUP} undeployed.` },
  },
  {
    args: ['deploy', 'unschedule', '--group-id', GROUP],
    request: `DELETE policy-groups/${GROUP}/schedule`,
    prints: { message: `Scheduled deployment canceled for group ${GROUP}.` },
  },
  {
    args: ['analytics', 'simulation', 'cancel', '--id', SIMULATION],
    request: `DELETE analytics/simulations/${SIMULATION}`,
    prints: { message: `Simulation ${SIMULATION} canceled.` },
  },
  {
    args: ['verify', 'acknowledge', '--id', VERIFICATION, '--reason', 'test'],
    request: `POST verifications/${VERIFICATION}/acknowledgement`,
    prints: ACKNOWLEDGED,
  },
  {
    args: ['replay', 'cancel', '--id', JOB],
    request: `POST replay/jobs/${JOB}/cancel`,
    prints: { message: `Replay job ${JOB} canceled.` },
  },
];

/** Runs a command and checks that it made exactly these requests and printed this JSON. */
async function expectJson(label, args, requests, prints, options) {
  const before = received.length;
  const r = await run(args, options);
  const made = received.slice(before);
  check(
    label,
    r.status === 0 &&
      JSON.stringify(made) === JSON.stringify(requests) &&
      JSON.stringify(json(r.stdout)) === JSON.stringify(prints),
    `${show(r)}, sent ${JSON.stringify(made)}`,
  );
}

// -- Without a terminal ------------------------------------------

console.log('\n  Without a terminal\n');

for (const { args } of ASKING) {
  for (const stdin of ['closed', 'open']) {
    const before = received.length;
    const r = await run(args, { stdin });
    check(
      `${args.slice(0, 3).join(' ')} refuses with stdin ${stdin}`,
      !r.hung &&
        r.status === 1 &&
        r.stdout === '' &&
        json(r.stderr)?.errorCode === 'CLI_ERROR' &&
        json(r.stderr)?.message === NO_TERMINAL &&
        received.length === before,
      `${show(r)}, sent ${JSON.stringify(received.slice(before))}`,
    );
  }
}

for (const { args, request, prints } of ASKING) {
  await expectJson(
    `${args.slice(0, 3).join(' ')} --force sends ${request.split(' ')[0]} and prints JSON`,
    [...args, '--force'],
    [request],
    prints,
  );
}

for (const { args, request } of ASKING) {
  const [method, path] = request.split(' ');
  const before = received.length;
  const r = await run(['--dry-run', ...args]);
  check(
    `--dry-run ${args.slice(0, 3).join(' ')} previews without asking and sends nothing`,
    r.status === 0 &&
      r.stdout.startsWith(`${method} ${baseUrl}/${path}\n`) &&
      received.length === before,
    `${show(r)}, sent ${JSON.stringify(received.slice(before))}`,
  );
}

// -- JSON output -------------------------------------------------

console.log('\n  JSON output\n');

const UNREGISTERED = `GET policy-groups/${GROUP}/versions/${VERSION}/unregistered-facts`;

await expectJson(
  'deploy publish prints a message',
  ['deploy', 'publish', '--group-id', GROUP, '--version-id', VERSION, '--memo', 'test'],
  [UNREGISTERED, `POST policy-groups/${GROUP}/versions/${VERSION}/publish`],
  { message: `Version ${VERSION} published.` },
);
await expectJson(
  'deploy live prints a message',
  ['deploy', 'live', '--group-id', GROUP, '--version-id', VERSION, '--memo', 'test'],
  [UNREGISTERED, `POST policy-groups/${GROUP}/deploy`],
  { message: `Version ${VERSION} deployed to live.` },
);
await expectJson(
  'deploy schedule prints the schedule',
  ['deploy', 'schedule', '--group-id', GROUP, '--version-id', VERSION, '--memo', 'test'],
  [`POST policy-groups/${GROUP}/schedule`],
  SCHEDULE,
);
await expectJson(
  'groups reorder prints a message',
  ['groups', 'reorder', '--group-ids', GROUP],
  ['PATCH policy-groups/reorder'],
  { message: '1 groups reordered.' },
);
await expectJson(
  'rules reorder prints a message',
  ['rules', 'reorder', '--group-id', GROUP, '--version-id', VERSION, '--rule-ids', RULE],
  [`PATCH policy-groups/${GROUP}/versions/${VERSION}/rules/reorder`],
  { message: '1 rules reordered.' },
);
await expectJson(
  'rules toggle prints a message',
  ['rules', 'toggle', '--group-id', GROUP, '--version-id', VERSION, '--id', RULE, '--enabled', 'false'],
  [`PATCH policy-groups/${GROUP}/versions/${VERSION}/rules/${RULE}/enabled`],
  { message: `Rule ${RULE} disabled.` },
);
await expectJson(
  'analytics simulation start prints only the simulation',
  ['analytics', 'simulation', 'start', '--json', `{"policyVersionId":"${VERSION}"}`],
  ['POST analytics/simulations'],
  STARTED,
);

const EXPORTS = [
  { args: ['facts', 'export'], request: 'GET schema/facts/export', verb: 'Exported to' },
  {
    args: ['analytics', 'simulation', 'export', '--id', SIMULATION],
    request: `GET analytics/simulations/${SIMULATION}/export`,
    verb: 'Exported to',
  },
  {
    args: ['verify', 'export', '--id', VERIFICATION],
    request: `GET verifications/${VERIFICATION}/export`,
    verb: 'Exported to',
  },
  {
    args: ['replay', 'export', '--id', JOB],
    request: `GET replay/jobs/${JOB}/export`,
    verb: 'Exported to',
  },
];
for (const { args, request, verb } of EXPORTS) {
  const output = join(home, `${args[0]}-export.csv`);
  await expectJson(
    `${args.slice(0, 3).join(' ')} --output prints a message`,
    [...args, '--as', 'csv', '--output', output],
    [request],
    { message: `${verb} ${output}` },
  );
  check(`${args.slice(0, 3).join(' ')} --output writes the file`, readFileSync(output, 'utf-8') === FILE);
}

{
  const output = join(home, 'template.csv');
  await expectJson(
    'analytics dataset template --output prints a message',
    ['analytics', 'dataset', 'template', '--group-id', GROUP, '--version-id', VERSION, '--output', output],
    [`GET analytics/groups/${GROUP}/versions/${VERSION}/dataset-template`],
    { message: `Template saved to ${output}` },
  );
  check('analytics dataset template --output writes the file', readFileSync(output, 'utf-8') === FILE);
}

{
  const r = await run(['--format', 'table', 'groups', 'delete', '--id', GROUP, '--force']);
  check(
    '--format table prints the message after a check mark',
    r.status === 0 && r.stdout === `✓ Group ${GROUP} deleted.\n`,
    show(r),
  );
}

// -- auth --------------------------------------------------------

console.log('\n  auth\n');

const configPath = join(home, '.lexq', 'config.json');
const savedKey = () => (existsSync(configPath) ? json(readFileSync(configPath, 'utf-8'))?.apiKey : undefined);
const SAVED = { message: `API key saved to ${configPath}` };

{
  const r = await run(['auth', 'login'], { stdin: 'lexq_test_key_one\n', auth: false });
  check(
    'auth login saves a piped key and prints a message',
    r.status === 0 &&
      JSON.stringify(json(r.stdout)) === JSON.stringify(SAVED) &&
      savedKey() === 'lexq_test_key_one',
    show(r),
  );
}
{
  const r = await run(['auth', 'login'], { stdin: 'lexq_test_key_two', auth: false });
  check(
    'auth login saves a piped key without a line feed',
    r.status === 0 &&
      JSON.stringify(json(r.stdout)) === JSON.stringify(SAVED) &&
      savedKey() === 'lexq_test_key_two',
    show(r),
  );
}
{
  const r = await run(['auth', 'login'], { stdin: 'closed', auth: false });
  check(
    'auth login refuses when stdin has no line, and keeps the saved key',
    r.status === 1 &&
      r.stdout === '' &&
      json(r.stderr)?.errorCode === 'CLI_ERROR' &&
      json(r.stderr)?.message === 'No API key was given. Nothing was saved.' &&
      savedKey() === 'lexq_test_key_two',
    show(r),
  );
}
{
  const r = await run(['auth', 'login'], { stdin: '  \n', auth: false });
  check(
    'auth login refuses an empty line',
    r.status === 1 &&
      json(r.stderr)?.message === 'API key cannot be empty.' &&
      savedKey() === 'lexq_test_key_two',
    show(r),
  );
}
{
  const r = await run(['auth', 'logout'], { auth: false });
  check(
    'auth logout prints a message and removes the key',
    r.status === 0 &&
      JSON.stringify(json(r.stdout)) === JSON.stringify({ message: 'Credentials removed.' }) &&
      !existsSync(configPath),
    show(r),
  );
}

stub.close();
rmSync(home, { recursive: true, force: true });

console.log(`\n  ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
