#!/usr/bin/env node
// ---------------------------------------------------------------
// LexQ CLI: Global Options Test
// ---------------------------------------------------------------
//
// Each command must pass --api-key, --base-url, --dry-run and --verbose on to its request. If its
// code leaves one out, the command ignores that option without an error. `lexq status` and `lexq
// analytics dataset template` used to send their request even with --dry-run, and `lexq auth
// logout` used to delete the saved key.
//
// This test runs each command that sends a request, once with --dry-run and once with --verbose,
// each time with a HOME, a working directory and a stub on 127.0.0.1 of its own.
//
//   --dry-run  prints the request, with the base URL and the key from the options, sends nothing,
//              writes no file and leaves the saved key as it was.
//   --verbose  shows the method and URL of each request it sends, and the status of the answer, on
//              stderr. Each request goes to the base URL and carries the key from the options.
//
// Neither prints the whole key.
//
// `lexq auth login` and `lexq auth logout` send nothing, so only --dry-run is checked for them.
// `lexq serve` is in local-server-settings.mjs. The list below must name every command that --help
// lists, so a new command fails here until it has a line.
//
// Usage:
//   pnpm build && node tests/global-options.mjs
// ---------------------------------------------------------------

import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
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
  console.error(`\n  ${RED}dist/ is missing: run pnpm build first${NC}\n`);
  process.exit(1);
}

// What each command needs to send its request, plus --output where it can write a file. `ID`
// stands for an ID. A command that asks for confirmation takes --force, which must not override
// --dry-run.
const REQUESTS = `
status
auth whoami
groups list
groups get --id ID
groups create --json {"name":"n"}
groups update --id ID --json {"name":"n"}
groups delete --id ID --force
groups reorder --group-ids ID
groups ab-test start --group-id ID --version-id ID --traffic-rate 10
groups ab-test stop --group-id ID --force
groups ab-test adjust --group-id ID --traffic-rate 10
versions list --group-id ID
versions get --group-id ID --id ID
versions create --group-id ID --json {"commitMessage":"m"}
versions update --group-id ID --id ID --json {"commitMessage":"m"}
versions delete --group-id ID --id ID --force
versions clone --group-id ID --id ID
rules list --group-id ID --version-id ID
rules get --group-id ID --version-id ID --id ID
rules create --group-id ID --version-id ID --json {"name":"n"}
rules update --group-id ID --version-id ID --id ID --json {"name":"n"}
rules delete --group-id ID --version-id ID --id ID --force
rules reorder --group-id ID --version-id ID --rule-ids ID
rules toggle --group-id ID --version-id ID --id ID --enabled true
facts list
facts create --key k --name n --type NUMBER
facts update --id ID --name n
facts delete --id ID --force
facts export --output written.csv
facts action-metadata
facts unregistered --group-id ID --version-id ID
domain-templates list
domain-templates preview --template ECOMMERCE
domain-templates apply --template ECOMMERCE --force
deploy publish --group-id ID --version-id ID --memo m
deploy live --group-id ID --version-id ID --memo m
deploy rollback --group-id ID --memo m --force
deploy undeploy --group-id ID --memo m --force
deploy history
deploy detail --id ID
deploy overview
deploy deployable --group-id ID
deploy gate --group-id ID --version-id ID
deploy diff --base ID --target ID
deploy schedule --group-id ID --version-id ID --memo m
deploy unschedule --group-id ID --force
deploy schedules
analytics dry-run --version-id ID --json {"facts":{}}
analytics dry-run-compare --json {"facts":{},"versionIdA":"a","versionIdB":"b"}
analytics requirements --group-id ID --version-id ID
analytics simulation start --json {"name":"n"}
analytics simulation status --id ID
analytics simulation list
analytics simulation cancel --id ID --force
analytics simulation export --id ID --output written.csv
analytics dataset upload --file data.csv
analytics dataset template --group-id ID --version-id ID --output written.csv
verify start --version-id ID
verify status --id ID
verify list
verify acknowledge --id ID --reason r --force
verify export --id ID --output written.csv
profile ID
history list
history get --id ID
history stats
replay decision --trace-id ID --version-id ID
replay start --version-id ID --from 2026-12-01 --to 2026-12-02
replay list
replay get --id ID
replay cancel --id ID --force
replay export --id ID --output written.csv
provenance get --trace-id ID
provenance reveal-audits
logs list
logs get --id ID
webhook-subscriptions list
webhook-subscriptions get --id ID
webhook-subscriptions save --json {"name":"n"}
webhook-subscriptions delete --id ID --force
webhook-subscriptions test --id ID
`
  .trim()
  .split('\n')
  .map((line) => line.split(' '));

const NO_REQUEST = [['auth', 'login'], ['auth', 'logout'], ['serve']];

/** The words of a command before its arguments: `groups ab-test start`. */
const nameOf = (words) => words.join(' ').split(/ (?:ID|--)/)[0];

const ID = '00000000-0000-4000-8000-000000000001';
const KEY = 'option-key-1234';
const MASKED_KEY = 'opti****1234';
const SAVED = '{"apiKey":"saved-key-5678","baseUrl":"http://127.0.0.1:9/saved"}';
const root = mkdtempSync(join(tmpdir(), 'lexq-cli-global-options-test-'));

/**
 * Runs the CLI in a HOME and a working directory of its own, against a stub of its own, with the
 * key and the base URL given as options. A run still going after 20 seconds is stopped.
 */
async function run(flags, words, stdin = '') {
  const home = mkdtempSync(join(root, 'run-'));
  const work = join(home, 'work');
  const config = join(home, '.lexq', 'config.json');
  mkdirSync(work);
  mkdirSync(join(home, '.lexq'));
  writeFileSync(config, SAVED);
  writeFileSync(join(work, 'data.csv'), 'age\n25\n');

  const sent = [];
  const stub = createServer((req, res) => {
    sent.push({ line: `${req.method} ${req.url}`, key: req.headers['x-api-key'] });
    req.resume();
    req.on('end', () => {
      const file = /\/(export|dataset-template)\b/.test(req.url);
      res.writeHead(200, {
        'content-type': file ? 'text/csv' : 'application/json',
        ...(file && { 'content-disposition': 'attachment; filename="file.csv"' }),
      });
      res.end(file ? 'age\n25\n' : '{"result":"SUCCESS","data":{}}');
    });
  });
  await new Promise((resolve) => stub.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${stub.address().port}/option`;

  const args = [CLI, '--api-key', KEY, '--base-url', base, ...flags];
  const child = spawn(process.execPath, [...args, ...words.map((w) => (w === 'ID' ? ID : w))], {
    cwd: work,
    env: { PATH: process.env.PATH, HOME: home },
    timeout: 20_000,
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf-8').on('data', (chunk) => (stdout += chunk));
  child.stderr.setEncoding('utf-8').on('data', (chunk) => (stderr += chunk));
  child.stdin.on('error', () => {}).end(stdin);
  const status = await new Promise((resolve) => child.on('close', resolve));
  stub.close();

  return {
    status,
    stdout,
    stderr,
    output: stdout + stderr,
    sent,
    base,
    written: readdirSync(work).filter((name) => name !== 'data.csv'),
    saved: existsSync(config) ? readFileSync(config, 'utf-8') : undefined,
  };
}

/** Runs `work` on every item, as many at a time as there are processors. */
async function each(items, work) {
  const queue = [...items];
  const lane = async () => {
    while (queue.length > 0) await work(queue.shift());
  };
  await Promise.all(Array.from({ length: availableParallelism() }, lane));
}

const show = (r) =>
  `exit ${r.status}, sent ${JSON.stringify(r.sent)}, wrote ${JSON.stringify(r.written)}, ` +
  `saved key ${r.saved === SAVED ? 'kept' : 'changed'}, ${(r.stderr || r.stdout).trim().slice(0, 200)}`;

console.log('\n  Global options\n');

// -- The list names every command ---------------------------------

const names = [...REQUESTS, ...NO_REQUEST].map(nameOf);

/** The names --help lists under a command group, with the group's own in front. */
async function listed(group) {
  const { stdout } = await run([], [...group, '--help']);
  // Commander's own list comes first. A group's help text can hold a second one.
  const list = stdout.split(/^Commands:$/m)[1] ?? '';
  return list
    .slice(1)
    .split('\n\n')[0]
    .split('\n')
    .map((line) => line.match(/^ {2}([a-z][a-z-]*)/)?.[1])
    .filter((name) => name && name !== 'help')
    .map((name) => [...group, name]);
}

const found = [];
let level = [[]];
while (level.length > 0) {
  const next = [];
  await each(level, async (group) => {
    for (const path of await listed(group)) {
      const name = path.join(' ');
      if (names.some((known) => known.startsWith(`${name} `))) next.push(path);
      else found.push(name);
    }
  });
  level = next;
}
const unlisted = found.filter((name) => !names.includes(name));
const gone = names.filter((name) => !found.includes(name));
check(
  `this test names the ${found.length} commands that --help lists`,
  unlisted.length === 0 && gone.length === 0,
  `not in this test: ${unlisted.join(', ') || 'none'}; not in --help: ${gone.join(', ') || 'none'}`,
);

// -- Commands that send a request ----------------------------------

const ignoredDryRun = [];
const ignoredVerbose = [];
await each(REQUESTS, async (words) => {
  const preview = await run(['--dry-run'], words);
  const [request] = preview.stdout.split('\n');
  if (
    preview.status !== 0 ||
    preview.sent.length > 0 ||
    preview.written.length > 0 ||
    preview.saved !== SAVED ||
    !/^(GET|POST|PUT|PATCH|DELETE) /.test(request) ||
    !request.includes(` ${preview.base}/`) ||
    !preview.stdout.includes(`X-API-KEY: ${MASKED_KEY}\n`) ||
    preview.output.includes(KEY)
  ) {
    ignoredDryRun.push(`${nameOf(words)}: ${show(preview)}`);
  }

  const real = await run(['--verbose'], words);
  const shown = (arrow) => real.stderr.split('\n').filter((line) => line.startsWith(arrow)).length;
  if (
    real.status !== 0 ||
    real.sent.length === 0 ||
    real.sent.some(({ line, key }) => key !== KEY || !line.includes(' /option/')) ||
    shown('→ ') !== real.sent.length ||
    shown('← ') !== real.sent.length ||
    real.output.includes(KEY)
  ) {
    ignoredVerbose.push(`${nameOf(words)}: ${show(real)}`);
  }
});
check(
  `--dry-run: ${REQUESTS.length} commands print the request and change nothing`,
  ignoredDryRun.length === 0,
  ignoredDryRun.join('\n          '),
);
check(
  `--verbose: ${REQUESTS.length} commands show each request and its status, and use the base URL and key given`,
  ignoredVerbose.length === 0,
  ignoredVerbose.join('\n          '),
);

// -- Commands that change the saved key -----------------------------

for (const [words, stdin] of [
  [['auth', 'login'], 'new-key\n'],
  [['auth', 'logout'], ''],
]) {
  const r = await run(['--dry-run'], words, stdin);
  check(
    `--dry-run: ${words.join(' ')} keeps the saved key and says so`,
    r.status === 0 && r.saved === SAVED && r.stdout.includes('"message": "Nothing was '),
    show(r),
  );
}

rmSync(root, { recursive: true, force: true });

console.log(`\n  ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
