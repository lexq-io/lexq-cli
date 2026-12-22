#!/usr/bin/env node
// ---------------------------------------------------------------
// LexQ CLI: Key Destination Test
// ---------------------------------------------------------------
//
// The API key goes only to the base URL, and unencrypted only to localhost, 127.0.0.1 and [::1].
//
// 1. A redirect is an error. It used to be followed, so the host it named got the key, and
//    `lexq groups create` behind a 301 was sent on as a GET and printed a list as its result.
// 2. An http:// base URL on any other host is refused before anything is sent.
// 3. A key with a space, a line break or a non-ASCII character inside it is refused, and the error
//    does not show it. The error for a line break used to print the whole key. Spaces and line
//    breaks around a key are left out.
//
// Every request goes to a stub on 127.0.0.1, and HOME is an empty folder.
//
// Usage:
//   pnpm build && node tests/key-destination.mjs
// ---------------------------------------------------------------

import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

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

const home = mkdtempSync(join(tmpdir(), 'lexq-cli-key-test-'));
const show = (value) => JSON.stringify(value).slice(0, 400);

/** A server that records the key of every request it gets. `reply` answers. */
async function stub(reply) {
  const keys = [];
  const server = createServer((req, res) => {
    keys.push(req.headers['x-api-key']);
    reply(req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { keys, url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

const answerWithList = (req, res) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end('{"result":"SUCCESS","data":[]}');
};

/** Runs one command and returns its exit code, its output, and its error as an object. */
function lexq(...args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      env: { PATH: process.env.PATH, HOME: home },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('close', (code) => {
      let error;
      try {
        error = JSON.parse(stderr);
      } catch {
        // not JSON: the command printed no error, or not in the usual shape
      }
      resolve({ code, stdout, stderr, error });
    });
  });
}

/** Starts `lexq serve --mcp` with these variables and calls one tool. */
async function tool(variables, name, args) {
  const client = new Client({ name: 'key-destination-test', version: '0.0.0' });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [CLI, 'serve', '--mcp'],
      cwd: home,
      env: { HOME: home, ...variables },
    }),
  );
  const result = await client.callTool({ name, arguments: args });
  await client.close();
  return { isError: result.isError === true, text: result.content?.[0]?.text ?? '' };
}

// ── Redirects ──

console.log('\n  Redirects\n');

const other = await stub(answerWithList);
for (const status of [301, 302, 303, 307, 308]) {
  const location = `${other.url}/elsewhere`;
  const first = await stub((req, res) => {
    res.writeHead(status, { location, 'content-type': 'application/json' });
    res.end('{"message":"Moved"}');
  });
  const got = await lexq(
    '--base-url', first.url, '--api-key', 'test-key', 'groups', 'create', '--json', '{"name":"x"}',
  );
  check(
    `a ${status} fails with the address it names, and that host gets no request`,
    got.code === 1 &&
      got.stdout === '' &&
      got.error?.status === status &&
      got.error?.message.includes(location) &&
      first.keys.length === 1 &&
      other.keys.length === 0,
    show({ got, first: first.keys, other: other.keys }),
  );
  first.close();
}

{
  const first = await stub((req, res) => {
    res.writeHead(302, { location: `${other.url}/elsewhere` });
    res.end();
  });
  const got = await tool(
    { LEXQ_API_KEY: 'test-key', PARTNER_BASE_URL: first.url },
    'lexq_whoami',
    {},
  );
  check(
    'a tool of the local server fails on a redirect too',
    got.isError && got.text.includes('does not follow redirects') && other.keys.length === 0,
    show({ got, other: other.keys }),
  );
  first.close();
}

// ── Base URL ──
// --dry-run prints the request without sending it, so no address here is contacted.

console.log('\n  Base URL\n');

const preview = (base) =>
  lexq('--dry-run', '--base-url', base, '--api-key', 'test-key-0123', 'groups', 'list');

const accepted = [
  'https://lexq.invalid/api',
  'http://localhost:9',
  'http://127.0.0.1:9',
  'http://[::1]:9',
];
const refused = [
  'http://lexq.invalid/api',
  'http://192.168.0.10',
  'http://0.0.0.0:9',
  'http://localhost.lexq.invalid',
  'http://127.0.0.1.lexq.invalid',
];
const previews = await Promise.all([...accepted, ...refused].map(preview));
accepted.forEach((base, i) => {
  const got = previews[i];
  check(
    `${base} is accepted`,
    got.code === 0 && got.stdout.startsWith(`GET ${base}/`),
    show(got),
  );
});
refused.forEach((base, i) => {
  const got = previews[accepted.length + i];
  check(
    `${base} is refused`,
    got.code === 1 && got.stdout === '' && got.error?.message.includes('must start with https://'),
    show(got),
  );
});

// ── Key ──

console.log('\n  API key\n');

const engine = await stub(answerWithList);
for (const [label, key] of [
  ['a line break', 'first-half\nsecond-half'],
  ['a space', 'first-half second-half'],
  ['a non-ASCII character', 'first-half\u00e9second-half'],
]) {
  const got = await lexq('--base-url', engine.url, '--api-key', key, 'groups', 'list');
  check(
    `a key with ${label} inside is refused, and the error does not show it`,
    got.code === 1 &&
      got.error?.errorCode === 'CLI_ERROR' &&
      !/first-half|second-half/.test(got.stdout + got.stderr) &&
      engine.keys.length === 0,
    show({ got, engine: engine.keys }),
  );
}

{
  const got = await tool(
    { LEXQ_API_KEY: 'first-half\nsecond-half', PARTNER_BASE_URL: engine.url },
    'lexq_whoami',
    {},
  );
  check(
    'a tool of the local server does not show it either',
    got.isError && !/first-half|second-half/.test(got.text) && engine.keys.length === 0,
    show({ got, engine: engine.keys }),
  );
}

{
  const key = '\u00a0test-key \n';
  const got = await lexq('--base-url', engine.url, '--api-key', key, 'groups', 'list');
  check(
    'spaces and line breaks around a key are left out, and the key is sent',
    got.code === 0 && engine.keys.length === 1 && engine.keys[0] === 'test-key',
    show({ got, engine: engine.keys }),
  );
}

engine.close();
other.close();
rmSync(home, { recursive: true, force: true });

console.log(`\n  ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
