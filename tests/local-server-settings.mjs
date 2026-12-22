#!/usr/bin/env node
// ---------------------------------------------------------------
// LexQ CLI: Local Server Settings Test
// ---------------------------------------------------------------
//
// `lexq serve --mcp` takes its API key and its base URL from --api-key and --base-url. For an
// option that is not given, it takes LEXQ_API_KEY or PARTNER_BASE_URL, and for a variable that is
// unset or empty, the value from ~/.lexq/config.json. It used to ignore the options, so its tools
// used a different key from the one given. An empty variable used to override the stored value:
// with an empty key, tools failed with AUTH even after `lexq auth login`, and with an empty base
// URL they failed with "Invalid URL".
//
// With --verbose it writes the method and URL of each request, and the status of the answer, to
// stderr. It refuses --dry-run.
//
// The test starts the server against a stub on 127.0.0.1, with a HOME of its own, and reads the
// key and the base URL from the request that the stub receives.
//
// Usage:
//   pnpm build && node tests/local-server-settings.mjs
// ---------------------------------------------------------------

import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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

/** The path and the key of every request the stub received. */
const received = [];
const stub = createServer((req, res) => {
  received.push({ path: req.url, key: req.headers['x-api-key'] });
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end('{"result":"SUCCESS","data":{}}');
});
await new Promise((resolve) => stub.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${stub.address().port}`;

const root = mkdtempSync(join(tmpdir(), 'lexq-cli-settings-test-'));
const loggedOut = join(root, 'logged-out');
mkdirSync(loggedOut);
const loggedIn = join(root, 'logged-in');
mkdirSync(join(loggedIn, '.lexq'), { recursive: true });
writeFileSync(
  join(loggedIn, '.lexq', 'config.json'),
  JSON.stringify({ apiKey: 'stored-key', baseUrl: `${origin}/stored` }),
);

const WHOAMI = { name: 'lexq_whoami', arguments: {} };

/** Starts the server with these variables and options, and calls one tool. */
async function call(home, variables, options = [], tool = WHOAMI) {
  const before = received.length;
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [CLI, 'serve', '--mcp', ...options],
    cwd: home,
    env: { HOME: home, ...variables },
    stderr: 'pipe',
  });
  let stderr = '';
  transport.stderr.on('data', (chunk) => (stderr += chunk));
  const client = new Client({ name: 'local-server-settings-test', version: '0.0.0' });
  await client.connect(transport);
  const result = await client.callTool(tool, { timeout: 10_000 });
  await client.close();
  return {
    isError: result.isError === true,
    text: result.content?.[0]?.text ?? '',
    sent: received.slice(before),
    stderr,
  };
}

// The request path shows which base URL was used: the stored one, the one in PARTNER_BASE_URL or
// the one given as an option.
const url = `${origin}/env`;
const BOTH_VARIABLES = { LEXQ_API_KEY: 'env-key', PARTNER_BASE_URL: url };
const BOTH_OPTIONS = ['--api-key', 'option-key', '--base-url', `${origin}/option`];
for (const [name, variables, options, key, path] of [
  ['no variable and no option', {}, [], 'stored-key', '/stored/whoami'],
  ['both variables', BOTH_VARIABLES, [], 'env-key', '/env/whoami'],
  [
    'an empty LEXQ_API_KEY',
    { LEXQ_API_KEY: '', PARTNER_BASE_URL: url },
    [],
    'stored-key',
    '/env/whoami',
  ],
  [
    'an empty PARTNER_BASE_URL',
    { LEXQ_API_KEY: 'env-key', PARTNER_BASE_URL: '' },
    [],
    'env-key',
    '/stored/whoami',
  ],
  ['both options', {}, BOTH_OPTIONS, 'option-key', '/option/whoami'],
  ['both options and both variables', BOTH_VARIABLES, BOTH_OPTIONS, 'option-key', '/option/whoami'],
  ['only --api-key', {}, ['--api-key', 'option-key'], 'option-key', '/stored/whoami'],
]) {
  const r = await call(loggedIn, variables, options);
  check(
    `${name}: sends ${key} to ${path}`,
    !r.isError && r.sent.length === 1 && r.sent[0].key === key && r.sent[0].path === path,
    `sent ${JSON.stringify(r.sent)}, answer ${r.text}`,
  );
}

for (const [name, home, variables, options, error] of [
  [
    'an empty LEXQ_API_KEY and no stored key',
    loggedOut,
    { LEXQ_API_KEY: '', PARTNER_BASE_URL: url },
    [],
    '"errorCode": "AUTH"',
  ],
  // As in any other command, an empty option does not fall back to another key or base URL.
  ['an empty --api-key', loggedIn, BOTH_VARIABLES, ['--api-key', ''], '"errorCode": "AUTH"'],
  ['an empty --base-url', loggedIn, BOTH_VARIABLES, ['--base-url', ''], 'Invalid URL'],
]) {
  const r = await call(home, variables, options);
  check(
    `${name}: fails with ${error} and sends nothing`,
    r.isError && r.text.includes(error) && r.sent.length === 0,
    `sent ${JSON.stringify(r.sent)}, answer ${r.text}`,
  );
}

// The tool that uploads a file from this computer builds its request apart from the others.
{
  const file = join(root, 'data.csv');
  writeFileSync(file, 'age\n25\n');
  const r = await call(loggedIn, BOTH_VARIABLES, BOTH_OPTIONS, {
    name: 'lexq_dataset_upload_file',
    arguments: { file },
  });
  check(
    'lexq_dataset_upload_file: sends option-key to the base URL given',
    r.sent.length === 1 &&
      r.sent[0].key === 'option-key' &&
      r.sent[0].path === '/option/analytics/datasets/upload',
    `sent ${JSON.stringify(r.sent)}, answer ${r.text}`,
  );
}

{
  const r = await call(loggedIn, {}, ['--verbose']);
  check(
    '--verbose: writes the request URL and the status to stderr, without the key',
    !r.isError &&
      r.stderr.includes(`→ GET ${origin}/stored/whoami\n`) &&
      r.stderr.includes('← 200 OK') &&
      !r.stderr.includes('stored-key'),
    `stderr ${r.stderr}, answer ${r.text}`,
  );
}

// stdin stays open here, as a client keeps it, so a server that started would not exit.
{
  const child = spawn(process.execPath, [CLI, '--dry-run', 'serve', '--mcp'], {
    cwd: loggedIn,
    env: { HOME: loggedIn },
    timeout: 10_000,
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => (stderr += chunk));
  const status = await new Promise((resolve) => child.on('close', resolve));
  check(
    '--dry-run: exits 1 with CLI_ERROR and starts no server',
    status === 1 && stderr.includes('"errorCode": "CLI_ERROR"') && stderr.includes('--dry-run'),
    `exit ${status}, stderr ${stderr}`,
  );
}

stub.close();
rmSync(root, { recursive: true, force: true });

console.log(`\n  ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
