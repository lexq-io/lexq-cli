# AGENTS.md — LexQ CLI Agent Guide

> **For AI Agents and AI-powered IDEs** (Claude Code, Cursor, Windsurf, Cline, Gemini CLI, Copilot, and others).

## What is this?

LexQ CLI (`@lexq/cli`, binary: `lexq`) manages a policy execution engine. Policies are business rules (if-then) that
evaluate input facts and produce actions: change a number such as a discount, set a fact, or record a rejection.

The CLI also doubles as an **MCP server** — run `lexq serve --mcp` to offer its commands as MCP tools to any
MCP-compatible AI client.

This file tells you how to use the CLI as an AI agent.

## Quick Start

```bash
# 1. Install
npm install -g @lexq/cli
# or: npx @lexq/cli

# 2. Authenticate
lexq auth login
# Enter API key when prompted

# 3. Verify
lexq auth whoami
```

## Skills

Detailed documentation lives in the `skills/` directory. **Read the relevant skill before executing commands.**

| Skill          | File                              | What it covers                                                                           |
|----------------|-----------------------------------|------------------------------------------------------------------------------------------|
| **Shared**     | `skills/lexq-shared/SKILL.md`     | Core concepts, auth, workflow, error codes. **Read first.**                              |
| **Groups**     | `skills/lexq-groups/SKILL.md`     | Policy groups, conflict resolution, A/B testing                                          |
| **Rules**      | `skills/lexq-rules/SKILL.md`      | Condition syntax, action types, mutex, examples                                          |
| **Simulation** | `skills/lexq-simulation/SKILL.md` | Dry run, compare, Impact Simulation, verification, deploy gate                           |
| **Execution**  | `skills/lexq-execution/SKILL.md`  | History, stats, failure logs, provenance, replay, latency profile, deployment monitoring |
| **Recipes**    | `skills/lexq-recipes/SKILL.md`    | End-to-end workflows (copy-paste ready)                                                  |

## Agent Rules

1. **Always read `lexq-shared/SKILL.md` before any task.** It contains ordering constraints you must follow.
2. **Always dry-run and verify before publishing.** Run `lexq analytics dry-run` with representative facts, and
   `lexq verify start` to check the inputs the dry runs did not cover.
3. **Never modify a non-DRAFT version.** Check version status first. Clone if needed.
4. **Always check facts before creating rules.** Run `lexq facts list` to know available keys and types.
5. **Leave `--format` at its default, `json`, and parse the output.** A command that writes a file chooses the file's format with `--as`, not `--format`.
6. **Copy full UUIDs from output.** Never guess or truncate IDs.
7. **Memo is required for all deploy operations.** `publish`, `live`, `rollback`, `undeploy` — every one needs `--memo`.
8. **Handle errors gracefully.** Check the error code and follow the action table in `lexq-shared/SKILL.md`.

## Complete Command Inventory

```
lexq auth login|logout|whoami
lexq status
lexq serve --mcp                                              # MCP stdio server mode
lexq groups list|get|create|update|delete|reorder
lexq groups ab-test start|stop|adjust
lexq versions list|get|create|update|delete|clone
lexq rules list|get|create|update|delete|reorder|toggle
lexq facts list|create|update|delete|export|action-metadata|unregistered
lexq domain-templates list|preview|apply
lexq deploy publish|live|rollback|undeploy|history|detail|overview|deployable|gate|diff|schedule|unschedule|schedules
lexq analytics dry-run|dry-run-compare|requirements
lexq analytics simulation start|status|list|cancel|export
lexq analytics dataset upload|template
lexq verify start|status|list|acknowledge|export
lexq profile <groupId>
lexq history list|get|stats
lexq replay decision|start|list|get|cancel|export
lexq provenance get|reveal-audits
lexq logs list|get
lexq webhook-subscriptions list|get|save|delete|test
```

## Example: Create and Deploy a Policy (Minimal)

```bash
# 1. Create group
GROUP=$(lexq groups create --json '{"name":"my-policy"}')
GID=$(echo $GROUP | jq -r '.id')

# 2. Create version
VERSION=$(lexq versions create --group-id $GID --json '{"commitMessage":"v1"}')
VID=$(echo $VERSION | jq -r '.id')

# 3. Register facts. The rule reads age and writes isAdult, and every key a rule writes must be registered.
lexq facts create --key age --name "User Age" --type NUMBER
lexq facts create --key isAdult --name "Is Adult" --type BOOLEAN

# 4. Add rule
lexq rules create --group-id $GID --version-id $VID --json '{
  "name": "Adult Check",
  "condition": {"type":"SINGLE","field":"age","operator":"GREATER_THAN_OR_EQUAL","value":18,"valueType":"NUMBER"},
  "actions": [{"type":"SET_FACT","parameters":{"targetVar":"isAdult","value":true}}]
}'

# 5. Test one input, then check every input. Poll until the status is COMPLETED or FAILED
lexq analytics dry-run --version-id $VID --debug --json '{"facts":{"age":25}}'
VERIFICATION=$(lexq verify start --version-id $VID)
lexq verify status --id $(echo $VERIFICATION | jq -r '.verificationId')
# report.gap.outcome is VALUE_GAP: ages under 18 match no rule, which is intended here

# 6. Deploy
lexq deploy publish --group-id $GID --version-id $VID --memo "v1"
lexq deploy live --group-id $GID --version-id $VID --memo "Initial deploy"
```

## Example: Subscribe to Deployment Notifications

Webhook subscriptions fire on deployment lifecycle events.

```bash
# Subscribe to Slack for deployment events
lexq webhook-subscriptions save --json '{
  "name": "Slack Deploy Notifications",
  "webhookUrl": "https://hooks.slack.com/services/XXX/YYY/ZZZ",
  "subscribedEvents": ["VERSION_PUBLISHED", "DEPLOYED", "ROLLED_BACK", "UNDEPLOYED", "DEPLOY_SCHEDULED"],
  "payloadFormat": "SLACK"
}'

# Test delivery
lexq webhook-subscriptions test --id <SUBSCRIPTION_ID>
```

## IDE-Specific Notes

### Cursor / Windsurf / Cline

Place this file in the project root. The IDE will auto-discover it.

### Claude Code

Reads this file through the root `CLAUDE.md`, which is a one-line import rather than a copy. There is no
Claude-specific document to keep in sync. The CLI guide is this file plus `skills/`; `CONTEXT.md` covers platform
architecture separately and ships alongside.

### Gemini CLI

Read this file and the skills directory. All commands are documented with full examples.

### MCP clients (Claude.ai, Claude Desktop, VS Code, etc.)

Connect via:

- **Cloud:** `https://mcp.lexq.io` (OAuth 2.1)
- **Local stdio:** `npx @lexq/cli serve --mcp`

Every command in the inventory above has an MCP tool, except `auth login`, `auth logout`, `status`, and `serve`.

## API Shape

- Base URL `https://api.lexq.io/api/v1/partners`, auth via the `X-API-KEY` header.
- Every response is an envelope: the success branch carries `data`; the failure branch carries `errorCode` +
  `message`. Surface both — never a bare "request failed".
- Pagination is asymmetric: requests send `page`/`size`, responses return `pageNo`/`pageSize`. Pages are 0-indexed.
- Fact keys start with a letter, then letters, numbers, and underscores. Casing is yours to choose
  and keys are case-sensitive. These docs use `camelCase`.
- Actions never call external systems. The engine mutates facts and records the decision — read the response and
  act on it yourself. Deployment lifecycle webhooks (`lexq webhook-subscriptions`) are the one push channel.

## Troubleshooting

| Problem                     | Solution                                                            |
|-----------------------------|---------------------------------------------------------------------|
| `Not authenticated`         | Run `lexq auth login`                                               |
| `P-` error on get/update    | Verify the ID exists via the corresponding `list` command           |
| Version is not DRAFT        | Clone it: `lexq versions clone`                                     |
| Publish rejected (`P-007`)  | Add or enable a rule: a version needs at least one enabled rule     |
| Deploy rejected (`P-071`)   | Run `lexq deploy gate` to see what the version still lacks          |
| `activationGroup` mismatch  | Set the same mode, strategy, and executionLimit as its other groups |
| `WH-` error on subscription | Webhook URL must be HTTPS and return 2xx for a POST                 |
| Network error               | Check `lexq status` for API health                                  |

When LexQ refuses a call, `errorCode` is of the form `<domain>-<number>` (`P-002`, `ACT-016`). See
`lexq-shared/SKILL.md` for the prefix table. The CLI sets the other codes itself: `AUTH` when there is no API key,
`UNKNOWN` when an error response has no LexQ code, such as one from a proxy, and `CLI_ERROR` for other errors. Some
usage errors, such as a missing `--memo` or an unknown option, print plain text without a code.

## Contributing in This Repo (coding agents)

- CLI commands and MCP tools stay in lock-step — a new command lands with its MCP tool in the same PR, sharing
  the single api-client layer.
- A pull request other than a release pull request does not change the version in package.json or server.json.
  Its body says whether the change is a patch, minor or major by the rule below, or that it changes nothing in
  the published package.
- Each release has a pull request of its own. It raises the version in package.json and server.json by the
  largest step (patch, minor or major) that any change merged since the last `v*` tag requires. After it merges,
  tag the merge commit `v<version>` and push the tag. That tag is what publishes, and a tag that disagrees with
  package.json is rejected before anything reaches npm.
- Pick the number by what breaks. A change is breaking when a call that used to work now fails or does something
  else. That includes removing or renaming a tool, command, option or parameter, changing a parameter's type,
  adding a required parameter or making an optional one required, and narrowing the values a parameter accepts.
  Raising the Node floor or moving a peer dependency to a new major version is breaking too. A breaking change
  raises the major number. A new tool, command, option, optional parameter or export from `@lexq/cli/mcp` raises
  the minor, and anything else, including a changed description, raises the patch.
- Gates before commit: `pnpm typecheck` (zero errors), `pnpm lint` (zero warnings), `pnpm test:fact-key`,
  `pnpm test:decimals`.
- Multi-line CLI help and MCP tool descriptions use `dedent` — template-literal indentation leaks into LLM context.
- Types mirror engine DTOs exactly; never invent response shapes.