#!/usr/bin/env node
// ---------------------------------------------------------------
// LexQ CLI: Rules Toggle Test
// ---------------------------------------------------------------
//
// `lexq rules toggle --enabled <value>` sent `isEnabled: true` only for the exact word `true`, and
// `isEnabled: false` for anything else, so `--enabled TRUE` or `--enabled yes` disabled the rule.
// This test checks that `true` and `false` send what they say, and that values other than these
// two, such as `TRUE`, `yes` and the empty string, are refused before a request is sent. The
// command talks to a stub on 127.0.0.1 with an empty HOME.
//
// Usage:
//   pnpm build && node tests/rules-toggle.mjs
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

const GROUP = '00000000-0000-4000-8000-000000000001';
const VERSION = '00000000-0000-4000-8000-000000000002';
const RULE = '00000000-0000-4000-8000-000000000003';

/** Every request the stub received, with its body as sent. */
const received = [];
const stub = createServer((req, res) => {
  let body = '';
  req.setEncoding('utf-8');
  req.on('data', (chunk) => (body += chunk));
  req.on('end', () => {
    received.push({ method: req.method, path: req.url, body });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"result":"SUCCESS"}');
  });
});
await new Promise((resolve) => stub.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${stub.address().port}/api/v1/partners`;
const home = mkdtempSync(join(tmpdir(), 'lexq-cli-toggle-test-'));

// Async on purpose: the stub runs in this process, so a blocking spawn would never be answered.
function toggle(enabled) {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [
        CLI,
        '--no-color',
        '--api-key',
        'test-key',
        '--base-url',
        baseUrl,
        'rules',
        'toggle',
        '--group-id',
        GROUP,
        '--version-id',
        VERSION,
        '--id',
        RULE,
        '--enabled',
        enabled,
      ],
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

const PATH = `/api/v1/partners/policy-groups/${GROUP}/versions/${VERSION}/rules/${RULE}/enabled`;

for (const [value, sent] of [
  ['true', true],
  ['false', false],
]) {
  const before = received.length;
  const r = await toggle(value);
  const made = received.slice(before);
  check(
    `--enabled ${value} sends isEnabled: ${sent}`,
    r.status === 0 &&
      made.length === 1 &&
      made[0].method === 'PATCH' &&
      made[0].path === PATH &&
      parse(made[0].body)?.isEnabled === sent,
    `status ${r.status}, stderr ${r.stderr.trim()}, sent ${JSON.stringify(made)}`,
  );
}

for (const value of ['TRUE', 'False', 'yes', '1', '']) {
  const before = received.length;
  const r = await toggle(value);
  const printed = parse(r.stderr);
  check(
    `--enabled ${JSON.stringify(value)} is refused before anything is sent`,
    r.status === 1 &&
      printed?.errorCode === 'CLI_ERROR' &&
      printed?.message === `--enabled takes true or false, not ${JSON.stringify(value)}.` &&
      received.length === before,
    `status ${r.status}, stderr ${r.stderr.trim()}, sent ${JSON.stringify(received.slice(before))}`,
  );
}

stub.close();
rmSync(home, { recursive: true, force: true });

console.log(`\n  ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
