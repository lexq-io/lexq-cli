---
name: lexq-shared
description: Core concepts, authentication, the standard workflow from creating a policy group to deploying a version, global options, pagination, and error codes for the lexq CLI. Read this skill before any other LexQ skill and before running lexq commands.
---

# LexQ CLI — Shared Context

> **Read this skill first.** All other LexQ skills assume you have read this document.

## What is LexQ?

LexQ is a **policy execution engine**. Customers define business rules (conditions → actions), deploy them to
production, and execute them via API — all without touching application code. Core differentiators are **pre-deploy
simulation** and **A/B testing** for rule versions.

## Authentication

```bash
# Store your API key (persisted at ~/.lexq/config.json)
lexq auth login
# Enter your API Key: lexq_us_xxxxxxxxxxxxx

# Verify authentication
lexq auth whoami
```

Create the key with the **Manage** scope in the Console (Management → API Keys). An **Execute only** key is
for calling the execution API from your application and does not work with this CLI.

The API key is passed as `X-API-KEY` header on every request. You can also override per-command:

```bash
lexq groups list --api-key lexq_us_override_key
```

**Base URL:** `https://api.lexq.io/api/v1/partners` (default). Override with `--base-url`, which takes an `https://`
address, or an `http://` one on `localhost`, `127.0.0.1` or `[::1]`.

## Core Concepts

| Concept             | Description                                                                                                      | Analogy                |
|---------------------|------------------------------------------------------------------------------------------------------------------|------------------------|
| **Policy Group**    | A container for rule versions. Has a lifecycle status (ACTIVE / DISABLED / ARCHIVED).                            | Git repository         |
| **Policy Version**  | A snapshot of rules within a group. DRAFT → ACTIVE → EXPIRED; ARCHIVED if deleted after it was published.        | Git branch / commit    |
| **Policy Rule**     | A condition + actions pair within a version. Evaluated in priority order.                                        | if-then statement      |
| **Fact Definition** | Input schema — declares available variables and their types (STRING, NUMBER, BOOLEAN, LIST_STRING, LIST_NUMBER). | Function parameter     |
| **Deployment**      | Promotes an ACTIVE version to live traffic. Supports rollback and scheduled arming.                              | Production release     |
| **Dry Run**         | Tests a single input against a DRAFT or ACTIVE version without side effects.                                     | Unit test              |
| **Verification**    | Checks every input a version can receive for gaps and for conflicts between rules.                               | Static analysis        |
| **Simulation**      | Batch-tests a version against historical execution data. Compares with a baseline.                               | Integration test suite |

## Standard Workflow

This is the typical lifecycle. **Always follow this order:**

```
1. lexq groups create          → Create a policy group
2. lexq versions create        → Create a DRAFT version inside it
3. lexq facts create           → Register input variables (if not already defined)
                               → --allowed-values / --min / --max constrain what callers may send
4. lexq rules create           → Add rules with conditions + actions
5. lexq analytics dry-run      → Test with sample facts (validate before publish)
6. lexq verify start           → Check every input the version can receive (validate before publish)
7. lexq deploy publish         → DRAFT → ACTIVE (locks the version)
8. lexq analytics simulation   → Batch-test against historical data with a baseline (optional)
9. lexq deploy live            → Deploy ACTIVE version to production
```

When your organization has turned on the deploy gate, step 9 is rejected with `P-071` until the version has a dry
run, a simulation, and a verification. If the verification has findings or undecided results, it must also be
acknowledged. `lexq deploy gate` shows what is missing.

### Critical Ordering Constraints

- **Cannot create rules without a DRAFT version.** Create the version first.
- **Cannot publish without at least one enabled rule.** Add or enable a rule before publishing.
  **Cannot modify an ACTIVE version.** Clone it to create a new DRAFT if changes are needed.
- **Cannot deploy a DRAFT version.** Must publish first (DRAFT → ACTIVE).
- **Always run `lexq analytics dry-run` and `lexq verify start` before publishing.** This is your safety net.

## Global Options

Every command accepts these flags, with one exception: `lexq serve --mcp` refuses `--dry-run`. Its tools can only
send requests, not preview them.

| Flag                     | Description                                | Default                               |
|--------------------------|--------------------------------------------|---------------------------------------|
| `--format <json\|table>` | How results are printed                    | `json`                                |
| `--api-key <key>`        | Override stored API key                    | from config                           |
| `--base-url <url>`       | Override API base URL                      | `https://api.lexq.io/api/v1/partners` |
| `--dry-run`              | Preview the HTTP request without executing | off                                   |
| `--verbose`              | Show URL, status and duration per request  | off                                   |
| `--no-color`             | Disable colored output                     | off                                   |

**Agent best practice:** Leave `--format` at its default, `json`, and parse the output programmatically. Use
`--format table` only when displaying to humans.

With `--format json`, a command that succeeds prints one JSON document on stdout: the data LexQ returned, or
`{"message": "..."}` for a change that returns no data, such as a delete or a deploy. Four cases print something
else: a file that an export or `analytics dataset template` prints when there is no `--output`; the request that
`--dry-run` shows; `--help` and `--version`; and `lexq serve --mcp`, which speaks MCP on stdout.

`--format` does not change a file. The commands that write one (`facts export`, `analytics simulation export`,
`verify export`, `replay export`, `analytics dataset template`) choose its format with `--as csv` or `--as json`.

## Command Groups

| Group                   | Commands                                                                                                                                | Description                     |
|-------------------------|-----------------------------------------------------------------------------------------------------------------------------------------|---------------------------------|
| `auth`                  | `login`, `logout`, `whoami`                                                                                                             | Authentication                  |
| `status`                | (root)                                                                                                                                  | API health check                |
| `groups`                | `list`, `get`, `create`, `update`, `delete`, `reorder` + `ab-test start\|stop\|adjust`                                                  | Policy group CRUD + A/B testing |
| `versions`              | `list`, `get`, `create`, `update`, `delete`, `clone`                                                                                    | Version CRUD                    |
| `rules`                 | `list`, `get`, `create`, `update`, `delete`, `reorder`, `toggle`                                                                        | Rule CRUD                       |
| `facts`                 | `list`, `create`, `update`, `delete`, `unregistered`, `export`, `action-metadata`                                                       | Fact definition CRUD            |
| `domain-templates`      | `list`, `preview`, `apply`                                                                                                              | Industry starter packs          |
| `deploy`                | `publish`, `live`, `rollback`, `undeploy`, `history`, `detail`, `overview`, `deployable`, `gate`, `diff`, `schedule`, `unschedule`, `schedules` | Deployment lifecycle            |
| `analytics`             | `dry-run`, `dry-run-compare`, `requirements`, `simulation start\|status\|list\|cancel\|export`, `dataset upload\|template`              | Testing & analysis              |
| `verify`                | `start`, `status`, `list`, `acknowledge`, `export`                                                                                      | Check every possible input      |
| `profile`               | (root, takes `<groupId>`)                                                                                                               | Per-rule latency profile        |
| `history`               | `list`, `get`, `stats`                                                                                                                  | Execution history               |
| `replay`                | `decision`, `start`, `list`, `get`, `cancel`, `export`                                                                                  | Decision replay                 |
| `provenance`            | `get`, `reveal-audits`                                                                                                                  | Decision provenance + PII audit |
| `logs`                  | `list`, `get`                                                                                                                           | Failure logs (read-only)        |
| `webhook-subscriptions` | `list`, `get`, `save`, `delete`, `test`                                                                                                 | Platform event webhooks         |
| `serve`                 | `--mcp`                                                                                                                                 | MCP server over stdio           |

## Pagination

Commands that take `--page` and `--size` return one page of results:

```json
{
  "content": [
    ...
  ],
  "totalElements": 42,
  "totalPages": 3,
  "pageNo": 0,
  "pageSize": 20
}
```

Pages are **0-indexed**. `groups list`, `rules list` and `domain-templates list` take neither `--page` nor `--size` and
return the whole list as an array.

## Error Handling

API errors return:

```json
{
  "result": "ERROR",
  "message": "Policy version not found.",
  "errorCode": "P-002"
}
```

`errorCode` is a stable identifier of the form `<domain>-<number>`. `message` is the
human-readable explanation and is localized by `Accept-Language`. **Branch on `errorCode`, never
on `message`.**

When LexQ refuses a call, the command prints the same `errorCode` on stderr and exits with 1:

```json
{
  "errorCode": "P-002",
  "message": "Policy version not found.",
  "status": 404
}
```

When LexQ's error envelope carries `data`, the output includes it as `data`. When a dry run fails
because one of its actions failed, `data` holds the dry run's `executionTraces` and
`decisionTraces`, and the failed rule's decision trace has `status: ERROR` and
`reasonCode: ACTION_ERROR`. `lexq serve --mcp` returns the same fields when LexQ refuses a tool's
request.

When no API key is passed with `--api-key` or stored by `lexq auth login`, a command that would
call LexQ (other than `lexq serve --mcp`) sends no request, prints `"errorCode": "AUTH"` with
`"status": 401` on stderr, and exits with 1. The CLI sets this code itself, so it does not have
the `<domain>-<number>` form.

Prefixes you will encounter through the CLI:

| Prefix | Domain                | Example cause                                  |
|--------|-----------------------|------------------------------------------------|
| `C-`   | Common validation     | Malformed or missing request field             |
| `A-`   | Auth                  | Invalid API key                                |
| `P-`   | Policy group/version  | Not found, wrong lifecycle state, already live |
| `ACT-` | Action parameters     | Missing or invalid action parameter            |
| `FD-`  | Fact definitions      | Duplicate key, system fact immutable, fact still referenced by rules |
| `AN-`  | Analytics             | Dry-run, simulation or verification failure    |
| `FL-`  | Failure logs          | Log not found                                  |
| `WH-`  | Webhook subscriptions | Invalid URL, delivery failure                  |
| `I-`   | Idempotency           | Duplicate idempotency key                      |

## Important Conventions

1. **Fact keys start with a letter,** then letters, numbers, and underscores. Casing is yours to
   choose and keys are case-sensitive. These docs use `camelCase`: `paymentAmount`, `customerTier`.
2. **IDs are opaque strings.** Always copy the full ID from list/create output. Do not guess it, and
   do not expect a certain format.
3. **Dates come in two shapes.** A date filter (`--start-date`, `--end-date`, `--from` / `--to` on
   `replay start` and `simulation list`) takes `yyyy-MM-dd` and means a whole calendar day in the
   organization time zone, not UTC. `lexq auth whoami` shows that zone as `tenantTimezone`. An
   instant (`--effective-from`, `--effective-to`, `--from` / `--to` on `profile`) takes ISO 8601
   with `Z` or an offset: `2026-10-01T00:00:00Z` or `2026-10-01T09:00:00+09:00`. Tables print
   times in UTC with a trailing `Z`.
4. **JSON bodies via `--json`.** Most create/update commands accept `--json '<body>'` for the request body.
5. **File input via `--file`.** `analytics dry-run`, `dry-run-compare`, `simulation start` accept
   `--file path/to/body.json` as an alternative to `--json`. `analytics dataset upload` requires
   `--file` (CSV or JSON). `simulation export` and `dataset template` write output with `--output`.
6. **Confirmation prompts.** The `delete` and `cancel` commands, `deploy rollback`, `deploy undeploy`,
   `deploy unschedule`, `groups ab-test stop`, `verify acknowledge` and `domain-templates apply` ask for
   confirmation when stdin and stderr are both terminals. Otherwise, as is usual when an agent or a script
   runs them, they fail at once with `CLI_ERROR` unless `--force` is passed. With `--dry-run` they send
   nothing and do not ask.

## Skill Formatting

Catalog-style skills (`lexq-recipes`) separate independent items with `---`. Narrative skills do
not use it outside the frontmatter. Never mix both in one file.