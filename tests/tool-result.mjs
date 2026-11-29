#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════
// LexQ CLI — Tool Result Test
// ═══════════════════════════════════════════════════════════════
//
// The local server's CallApi builds each successful result with successResult. A host that passes
// it the same data, meta, and status gets the same text. This drives the local server, the built
// binary over stdio, against a fake engine on 127.0.0.1, and checks the text of four answers:
//
//   - a publish, which carries meta and no data
//   - a 204 with no body
//   - a JSON export, which comes as a file
//   - an envelope whose data holds a decimal that a double cannot hold
//
// Usage:
//   pnpm build && node tests/tool-result.mjs
// ═══════════════════════════════════════════════════════════════

import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const CLI = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const TOOLS = fileURLToPath(new URL('../dist/mcp/register.js', import.meta.url));

const GREEN = '\x1b[0;32m';
const RED = '\x1b[0;31m';
const DIM = '\x1b[2m';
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
    if (detail) console.log(`       ${RED}→ ${detail}${NC}`);
  }
}

if (!existsSync(CLI) || !existsSync(TOOLS)) {
  console.error(`\n  ${RED}dist/ is missing — run pnpm build first${NC}\n`);
  process.exit(1);
}

const { successResult, formatUnregisteredFactWarning } = await import(TOOLS);

const GROUP = '00000000-0000-4000-8000-000000000001';
const VERSION = '00000000-0000-4000-8000-000000000002';
const RULE = '00000000-0000-4000-8000-000000000003';

const META = {
  unregisteredFacts: [
    {
      key: 'loyaltyTier',
      inferredType: 'STRING',
      confidence: 'EXACT',
      conflict: false,
      candidateTypes: null,
      suggestedName: 'Loyalty Tier',
      sources: [{ kind: 'CONDITION', operator: 'EQUALS', field: 'loyaltyTier' }],
    },
  ],
};
/** A JSON export as the engine writes it: pretty-printed, with " : " between a key and its value. */
const EXPORT = '[ {\n  "key" : "amount",\n  "type" : "NUMBER"\n} ]';
/** 34 digits after the point. A double keeps about 17. */
const DECIMAL = '0.1234567890123456789012345678901234';

const noContent = (status) => JSON.stringify({ status, message: 'No content.' }, null, 2);

// ── Fake engine ──
// Answers by request: a publish with meta and no data, a delete with 204, the fact export as a
// file, and anything else with an envelope whose data holds DECIMAL.

const engine = createServer(async (req, res) => {
  for await (const chunk of req) void chunk;
  const { pathname } = new URL(req.url, 'http://engine.test');
  if (pathname.endsWith('/publish')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ result: 'SUCCESS', meta: META }));
  } else if (req.method === 'DELETE') {
    res.writeHead(204);
    res.end();
  } else if (pathname.endsWith('/schema/facts/export')) {
    res.writeHead(200, {
      'content-type': 'application/json',
      'content-disposition': 'attachment; filename="facts.json"',
    });
    res.end(EXPORT);
  } else {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(`{"result":"SUCCESS","data":{"id":"${VERSION}","weight":${DECIMAL}}}`);
  }
});
await new Promise((resolve) => engine.listen(0, '127.0.0.1', resolve));
const BASE = `http://127.0.0.1:${engine.address().port}/api/v1/partners`;

// ── The local server ──

const home = mkdtempSync(join(tmpdir(), 'tool-result-test-'));
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [CLI, 'serve', '--mcp'],
  cwd: home,
  env: { HOME: home, LEXQ_API_KEY: 'test-key-0123456789', PARTNER_BASE_URL: BASE },
  stderr: 'pipe',
});
let serverLog = '';
transport.stderr?.on('data', (chunk) => (serverLog += chunk));
const client = new Client({ name: 'tool-result-test', version: '0.0.0' });
await client.connect(transport);

/** The text of each block of a result. */
const blocks = (result) => (result?.content ?? []).map((block) => block.text);

async function answer(name, args) {
  const result = await client.callTool({ name, arguments: args }, { timeout: 10_000 });
  return { isError: result.isError === true, blocks: blocks(result) };
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

console.log(`\n${DIM}  lexq serve --mcp against a fake engine${NC}\n`);

{
  const got = await answer('lexq_deploy_publish', {
    groupId: GROUP,
    versionId: VERSION,
    memo: 'test',
  });
  check(
    'a publish, which carries meta and no data, answers with its status and the warning',
    !got.isError && same(got.blocks, [noContent(200), formatUnregisteredFactWarning(META)]),
    JSON.stringify(got).slice(0, 300),
  );
  check(
    'successResult gives a host the same blocks for the same response',
    same(blocks(successResult(undefined, META, 200)), got.blocks),
  );
}

{
  const got = await answer('lexq_rules_delete', {
    groupId: GROUP,
    versionId: VERSION,
    ruleId: RULE,
  });
  check(
    'a 204 answers with its status',
    !got.isError && same(got.blocks, [noContent(204)]),
    JSON.stringify(got).slice(0, 300),
  );
}

{
  const got = await answer('lexq_facts_export', { format: 'json' });
  check(
    'a JSON export comes back as the file the engine sent, character for character',
    !got.isError && same(got.blocks, [EXPORT]),
    JSON.stringify(got).slice(0, 300),
  );
}

{
  const got = await answer('lexq_versions_get', { groupId: GROUP, versionId: VERSION });
  check(
    'an envelope answers with its data alone, and the decimal keeps every digit',
    !got.isError && same(got.blocks, [`{\n  "id": "${VERSION}",\n  "weight": ${DECIMAL}\n}`]),
    JSON.stringify(got).slice(0, 300),
  );
}

await client.close();
engine.close();
rmSync(home, { recursive: true, force: true });

if (fail > 0 && serverLog.trim()) {
  console.log(`\n${DIM}  local server stderr:${NC}\n${serverLog.trim()}`);
}
console.log(`\n  ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
