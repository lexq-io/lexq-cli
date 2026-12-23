#!/usr/bin/env node
// ---------------------------------------------------------------
// LexQ CLI: Whole Number Options Test
// ---------------------------------------------------------------
//
// `lexq replay start --max-records 10k` sent `maxRecords: null`, and LexQ then used its default of
// 1,000 records, which are billed. An empty `--max-records` was left out, with the same result. A
// fraction was sent as it was, and LexQ cut it: `--traffic-rate 33.3` became 33.
//
// This test checks that a whole number of at least 1 is sent as before, and that anything else is
// refused before a request is sent. The commands talk to a stub on 127.0.0.1 with an empty HOME.
//
// Usage:
//   pnpm build && node tests/whole-numbers.mjs
// ---------------------------------------------------------------

import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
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

/** The body of every request the stub received. */
const received = [];
const stub = createServer((req, res) => {
  let body = '';
  req.setEncoding('utf-8');
  req.on('data', (chunk) => (body += chunk));
  req.on('end', () => {
    received.push(JSON.parse(body));
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"result":"SUCCESS","data":{}}');
  });
});
await new Promise((resolve) => stub.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${stub.address().port}`;
const home = mkdtempSync(join(tmpdir(), 'lexq-cli-numbers-test-'));

// Async on purpose: the stub runs in this process, so a blocking spawn would never be answered.
function lexq(args) {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [CLI, '--api-key', 'test-key', '--base-url', baseUrl, ...args],
      { env: { PATH: process.env.PATH, HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let stderr = '';
    child.stdout.resume();
    child.stderr.setEncoding('utf-8');
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('close', (status) => resolve({ status, stderr }));
  });
}

const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const ID = '00000000-0000-4000-8000-000000000001';
const REPLAY = ['replay', 'start', '--version-id', ID, '--from', '2026-06-01', '--to', '2026-06-30'];

/** Each command with the option it takes and the field that option is sent as. */
const COMMANDS = [
  { args: REPLAY, flag: '--max-records', field: 'maxRecords' },
  {
    args: ['groups', 'ab-test', 'start', '--group-id', ID, '--version-id', ID],
    flag: '--traffic-rate',
    field: 'trafficRate',
  },
  {
    args: ['groups', 'ab-test', 'adjust', '--group-id', ID],
    flag: '--traffic-rate',
    field: 'trafficRate',
  },
];

for (const { args, flag, field } of COMMANDS) {
  const name = args.slice(0, args.findIndex((arg) => arg.startsWith('--'))).join(' ');

  received.length = 0;
  const sent = await lexq([...args, flag, '20']);
  check(
    `${name} ${flag} 20 sends ${field}: 20`,
    sent.status === 0 && received.length === 1 && received[0][field] === 20,
    `status ${sent.status}, stderr ${sent.stderr.trim()}, sent ${JSON.stringify(received)}`,
  );

  for (const value of ['10k', '1,000', '33.3', '0', '-5', '']) {
    received.length = 0;
    const r = await lexq([...args, `${flag}=${value}`]);
    const printed = parse(r.stderr);
    check(
      `${name} ${flag}=${JSON.stringify(value)} is refused before anything is sent`,
      r.status === 1 &&
        printed?.errorCode === 'CLI_ERROR' &&
        printed.message ===
          `${flag} takes a whole number of at least 1, not ${JSON.stringify(value)}.` &&
        received.length === 0,
      `status ${r.status}, stderr ${r.stderr.trim()}, sent ${JSON.stringify(received)}`,
    );
  }
}

received.length = 0;
const without = await lexq(REPLAY);
check(
  'replay start without --max-records sends no maxRecords',
  without.status === 0 && received.length === 1 && !('maxRecords' in received[0]),
  `status ${without.status}, stderr ${without.stderr.trim()}, sent ${JSON.stringify(received)}`,
);

stub.close();
rmSync(home, { recursive: true, force: true });

console.log(`\n  ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
