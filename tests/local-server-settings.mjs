#!/usr/bin/env node
// ---------------------------------------------------------------
// LexQ CLI: Local Server Settings Test
// ---------------------------------------------------------------
//
// `lexq serve --mcp` takes its API key from LEXQ_API_KEY and its base URL from PARTNER_BASE_URL.
// For a variable that is unset or empty, it takes the value from ~/.lexq/config.json. An empty
// variable used to override the stored value: with an empty key, tools failed with AUTH even after
// `lexq auth login`, and with an empty base URL they failed with "Invalid URL".
//
// The test starts the server against a stub on 127.0.0.1, with a HOME of its own, and reads the
// key and the base URL from the request that the stub receives.
//
// Usage:
//   pnpm build && node tests/local-server-settings.mjs
// ---------------------------------------------------------------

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

/** Starts the server with these variables and calls one tool. */
async function whoami(home, variables) {
  const before = received.length;
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [CLI, 'serve', '--mcp'],
    cwd: home,
    env: { HOME: home, ...variables },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'local-server-settings-test', version: '0.0.0' });
  await client.connect(transport);
  const result = await client.callTool({ name: 'lexq_whoami', arguments: {} }, { timeout: 10_000 });
  await client.close();
  return {
    isError: result.isError === true,
    text: result.content?.[0]?.text ?? '',
    sent: received.slice(before),
  };
}

// The request path shows which base URL was used: the stored one or the one in PARTNER_BASE_URL.
const url = `${origin}/env`;
for (const [name, variables, key, path] of [
  ['neither variable is set', {}, 'stored-key', '/stored/whoami'],
  [
    'both variables are set',
    { LEXQ_API_KEY: 'env-key', PARTNER_BASE_URL: url },
    'env-key',
    '/env/whoami',
  ],
  [
    'LEXQ_API_KEY is empty',
    { LEXQ_API_KEY: '', PARTNER_BASE_URL: url },
    'stored-key',
    '/env/whoami',
  ],
  [
    'PARTNER_BASE_URL is empty',
    { LEXQ_API_KEY: 'env-key', PARTNER_BASE_URL: '' },
    'env-key',
    '/stored/whoami',
  ],
]) {
  const r = await whoami(loggedIn, variables);
  check(
    `${name}: sends ${key} to ${path}`,
    !r.isError && r.sent.length === 1 && r.sent[0].key === key && r.sent[0].path === path,
    `sent ${JSON.stringify(r.sent)}, answer ${r.text}`,
  );
}

{
  const r = await whoami(loggedOut, { LEXQ_API_KEY: '', PARTNER_BASE_URL: url });
  check(
    'LEXQ_API_KEY is empty and no key is stored: fails with AUTH and sends nothing',
    r.isError && r.text.includes('"errorCode": "AUTH"') && r.sent.length === 0,
    `sent ${JSON.stringify(r.sent)}, answer ${r.text}`,
  );
}

stub.close();
rmSync(root, { recursive: true, force: true });

console.log(`\n  ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
