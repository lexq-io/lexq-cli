#!/usr/bin/env node
// ---------------------------------------------------------------
// LexQ CLI: Long Output Test
// ---------------------------------------------------------------
//
// A command that failed, or that was run with --dry-run, ended the process before a pipe had taken
// everything it printed. The error of a failed `lexq analytics dry-run` and the preview of a large
// body stopped in the middle of their JSON, after 64 KB on macOS.
//
// This test runs the built CLI with its output going to pipes and files, against a stub on
// 127.0.0.1 with an empty HOME, and checks that:
// - both arrive whole, and so does an export; the failed command exits 1 and the other two exit 0
// - a failed command, a --dry-run preview, or an export ends when the reader of a pipe has gone,
//   as in `lexq facts export | head -1`, and prints no stack trace
// - an export whose file is cut short, or that cannot be written at all, fails with an error in
//   JSON
//
// Usage:
//   pnpm build && node tests/long-output.mjs
// ---------------------------------------------------------------

import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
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
  console.error(`\n  ${RED}dist/ is missing: run pnpm build first${NC}\n`);
  process.exit(1);
}

/** About 1.9 MB once printed. */
const ROWS = Array.from({ length: 20_000 }, (_, i) => ({ row: i, text: 'x'.repeat(40) }));

/** About 1.3 MB. */
const CSV = 'key,name,type\n' + 'factKey,Fact name,NUMBER\n'.repeat(50_000);

const stub = createServer((req, res) => {
  req.resume();
  if (req.url.includes('/export')) {
    res.writeHead(200, {
      'content-type': 'text/csv',
      'content-disposition': 'attachment; filename="facts.csv"',
    });
    res.end(CSV);
    return;
  }
  res.writeHead(400, { 'content-type': 'application/json' });
  res.end(
    JSON.stringify({ result: 'ERROR', errorCode: 'ACT-001', message: 'no', data: { rows: ROWS } }),
  );
});
await new Promise((resolve) => stub.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${stub.address().port}`;
const home = mkdtempSync(join(tmpdir(), 'lexq-cli-long-test-'));
const bodyFile = join(home, 'body.json');
writeFileSync(bodyFile, JSON.stringify({ facts: { rows: ROWS } }));

/**
 * Runs one command with stdout and stderr as pipes. The reader of the pipe named in `closed` is
 * gone from the start, and that of the pipe named in `closes` leaves after the first part.
 * `stdout` is an open file that takes the place of the stdout pipe. With `short`, no file can grow
 * past 100 blocks, which is 51,200 or 102,400 bytes depending on the shell: like a full disk, the
 * limit cuts a write short.
 */
function lexq(args, { closed, closes, stdout = 'pipe', short = false } = {}) {
  return new Promise((resolve) => {
    const command = [
      ...(short ? ['/bin/sh', '-c', 'ulimit -f 100; exec "$@"', 'sh'] : []),
      ...[process.execPath, CLI, '--api-key', 'test-key', '--base-url', baseUrl, ...args],
    ];
    const child = spawn(command[0], command.slice(1), {
      env: { PATH: process.env.PATH, HOME: home },
      stdio: ['ignore', stdout, 'pipe'],
    });
    if (closed) child[closed].destroy();
    const text = { stdout: '', stderr: '' };
    for (const name of ['stdout', 'stderr']) {
      if (!child[name]) continue;
      child[name].setEncoding('utf-8');
      child[name].on('data', (chunk) => {
        text[name] += chunk;
        if (closes === name) child[name].destroy();
      });
    }
    const timer = setTimeout(() => child.kill('SIGKILL'), 20_000);
    child.on('close', (status, signal) => {
      clearTimeout(timer);
      resolve({ status, signal, ...text });
    });
  });
}

const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const VERSION = '00000000-0000-4000-8000-000000000001';
const FAILS = ['analytics', 'dry-run', '--version-id', VERSION, '--json', '{"facts":{}}'];
const PREVIEW = ['--dry-run', 'analytics', 'dry-run', '--version-id', VERSION, '--file', bodyFile];
const EXPORT = ['facts', 'export', '--as', 'csv'];

{
  const r = await lexq(FAILS);
  const printed = parse(r.stderr);
  check(
    'an error with a long data field is printed whole, and the command exits 1',
    r.status === 1 && printed?.errorCode === 'ACT-001' && printed.data.rows.length === ROWS.length,
    `status ${r.status} ${r.signal ?? ''}, ${r.stderr.length} characters on stderr`,
  );
}
{
  const r = await lexq(PREVIEW);
  const from = r.stdout.indexOf('{', r.stdout.indexOf('Body:'));
  const to = r.stdout.lastIndexOf('}') + 1;
  check(
    'a --dry-run preview of a long body is printed whole, and the command exits 0',
    r.status === 0 &&
      parse(r.stdout.slice(from, to))?.facts.rows.length === ROWS.length &&
      r.stdout.endsWith('(Use without --dry-run to execute)\n'),
    `status ${r.status} ${r.signal ?? ''}, ${r.stdout.length} characters on stdout`,
  );
}
{
  const r = await lexq(FAILS, { closes: 'stderr' });
  check(
    'a failed command exits 1 when the reader of its error goes away',
    r.status === 1,
    `status ${r.status} ${r.signal ?? ''}`,
  );
}
{
  const r = await lexq(FAILS, { closed: 'stdout' });
  check(
    'a failed command prints its error and nothing else when nobody reads stdout',
    r.status === 1 && parse(r.stderr)?.errorCode === 'ACT-001',
    `status ${r.status} ${r.signal ?? ''}, stderr ends with ${r.stderr.slice(-300)}`,
  );
}
{
  const r = await lexq(PREVIEW, { closes: 'stdout' });
  check(
    'a preview exits 0 and prints nothing on stderr when its reader goes away',
    r.status === 0 && r.stderr === '',
    `status ${r.status} ${r.signal ?? ''}, stderr ${r.stderr.slice(0, 200)}`,
  );
}
{
  const r = await lexq(EXPORT);
  check(
    'an export is printed whole, and the command exits 0',
    r.status === 0 && r.stdout === CSV && r.stderr === '',
    `status ${r.status} ${r.signal ?? ''}, ${r.stdout.length} characters on stdout`,
  );
}
{
  const r = await lexq(EXPORT, { closes: 'stdout' });
  check(
    'an export exits 0 and prints nothing on stderr when its reader goes away',
    r.status === 0 && r.stderr === '',
    `status ${r.status} ${r.signal ?? ''}, stderr ${r.stderr.slice(0, 200)}`,
  );
}

/** Runs the export with stdout redirected to a file that already holds one line. */
async function redirected(options) {
  const path = join(home, 'export.csv');
  const file = openSync(path, 'w');
  writeSync(file, 'first line\n');
  const r = await lexq(EXPORT, { stdout: file, ...options });
  closeSync(file);
  return { ...r, written: readFileSync(path, 'utf-8') };
}
{
  const r = await redirected();
  check(
    'an export redirected to a file is written whole, after what the file holds',
    r.status === 0 && r.stderr === '' && r.written === 'first line\n' + CSV,
    `status ${r.status} ${r.signal ?? ''}, ${r.written.length} characters in the file`,
  );
}
{
  const r = await redirected({ short: true });
  check(
    'an export whose file is cut short exits 1 with an error in JSON',
    r.status === 1 && parse(r.stderr)?.message.includes('EFBIG') && r.written.length < CSV.length,
    `status ${r.status} ${r.signal ?? ''}, ${r.written.length} characters in the file, stderr ${r.stderr.slice(0, 200)}`,
  );
}
if (existsSync('/dev/full')) {
  const full = openSync('/dev/full', 'w');
  const r = await lexq(EXPORT, { stdout: full });
  closeSync(full);
  check(
    'an export to a device that takes nothing exits 1 with an error in JSON',
    r.status === 1 && parse(r.stderr)?.message.includes('ENOSPC'),
    `status ${r.status} ${r.signal ?? ''}, stderr ${r.stderr.slice(0, 200)}`,
  );
} else {
  console.log('  SKIP an export to a device that takes nothing: this system has no /dev/full');
}

stub.close();
rmSync(home, { recursive: true, force: true });

console.log(`\n  ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
