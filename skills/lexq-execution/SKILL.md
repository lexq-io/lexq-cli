---
name: lexq-execution
description: Monitoring LexQ policies in production with the lexq CLI, including execution history and stats, failure logs, deployment status and history, scheduled deployments, Decision Provenance, Decision Replay, and the per-rule latency profile. Use when investigating a production decision, a failure, or how a deployment behaves. Also use when scheduling a deployment or replaying past decisions.
---

# LexQ CLI — Execution & Monitoring

> **Prerequisite:** Read `lexq-shared/SKILL.md` first.

## Overview

Once policies are deployed, the engine evaluates incoming facts against live rules. This skill covers **observing**
production behavior: execution history, statistics, failure logs, and deployment state.

## 1. Execution History

### List Executions

```bash
lexq history list --page 0 --size 20
```

Filter options:

| Flag                  | Description            | Example                   |
|-----------------------|------------------------|---------------------------|
| `--trace-id <id>`     | Filter by trace ID     | `--trace-id abc123`       |
| `--group-id <id>`     | Filter by policy group | `--group-id <gid>`        |
| `--version-id <id>`   | Filter by version      | `--version-id <vid>`      |
| `--status <status>`   | Filter by status       | `--status SUCCESS`        |
| `--start-date <date>` | First day, inclusive   | `--start-date 2025-01-01` |
| `--end-date <date>`   | Last day, inclusive    | `--end-date 2025-01-31`   |

Dates are `yyyy-MM-dd`, whole days in the organization time zone (`tenantTimezone` in
`lexq auth whoami`), not UTC.

Without dates the window is the last 30 days through today, so an empty list says nothing about
older executions. To see those, pass `--start-date`; how far back the list goes depends on the
organization's plan. With `--end-date` alone, the window is the last 30 days through that date.
A search with `--trace-id` has no default window.

### Execution Statuses

| Status     | Meaning                                        |
|------------|------------------------------------------------|
| `SUCCESS`  | At least one rule matched and actions executed |
| `NO_MATCH` | No rules matched                               |
| `ERROR`    | Engine error during evaluation                 |
| `TIMEOUT`  | Execution exceeded time limit                  |

If a rule you expect never appears in `decisionTraces`, check that it is enabled and that `policyVersionId` in the
traces is the version you expect. After a live version's `effectiveTo` passes, calls run a version that was live
earlier, or fail with `P-019` if there is none to go back to.

### Get Execution Detail

```bash
lexq history get --id <traceId>
```

Returns full detail including `requestFacts`, `requestContexts`, `resultTraces`, and `decisionTraces`.

### Execution Statistics

```bash
lexq history stats
```

Without dates the window is the last 30 days through today, in the organization time zone. At most
31 days per call; a longer range is rejected with `AN-039`. `--start-date` alone runs through
today.

Returns KPI summary:

```json
{
  "totalExecutions": 150000,
  "successCount": 142500,
  "noMatchCount": 5000,
  "failureCount": 2500,
  "successRate": 95.0,
  "avgLatencyMs": 8.5
}
```

Use stats to monitor:

- **Success rate** — the percentage of executions that ended in `SUCCESS`, from 0 to 100. No-match executions are
  part of the total, so read a low rate together with the no-match count.
- **Average latency** — should be single-digit ms under normal load
- **No-match count** — high values may indicate missing rules or incomplete fact definitions

## 2. Failure Logs

Failure logs record background tasks that failed. Two task types exist:

| Task type              | What failed                                                      |
|------------------------|------------------------------------------------------------------|
| `PLATFORM_WEBHOOK`     | A platform event webhook delivery (`lexq webhook-subscriptions`) |
| `SCHEDULED_DEPLOYMENT` | A scheduled deployment that could not be armed or executed       |

Policy execution failures do **not** land here — they surface in execution history with
status `ERROR`.

### List Failure Logs

```bash
lexq logs list --page 0 --size 20
```

Filter options:

| Flag                  | Description                             | Values                                     |
|-----------------------|-----------------------------------------|--------------------------------------------|
| `--task-type <type>`  | Task type                               | `PLATFORM_WEBHOOK`, `SCHEDULED_DEPLOYMENT` |
| `--status <status>`   | Log status                              | `PENDING`, `RESOLVED`, `IGNORED`           |
| `--keyword <kw>`      | Search in refId, refSubId, errorMessage | any string                                 |
| `--start-date <date>` | First day, inclusive                    | `2025-01-01`                               |
| `--end-date <date>`   | Last day, inclusive                     | `2025-01-31`                               |

Without dates the list covers 7 days back through today, in the organization time zone. A failure
older than that is left out even while it is still `PENDING`. Pass an earlier `--start-date` to
see it.

### Get Failure Log Detail

```bash
lexq logs get --id <logId>
```

Includes the original payload and error message. Use it to diagnose the failure.

### Resolve or Ignore a Log

The CLI can read failure logs but cannot resolve or ignore them. An organization admin does that in
the console: Management → Failure Logs (https://console.lexq.io/management/failure-logs). Resolving
and ignoring both remove the log from `PENDING`; they differ only in recorded intent. There is no
retry action either: the engine does not re-execute a failed task on request. Fix the cause at the
source (webhook endpoint, version state), then ask an admin to resolve the log.

## 3. Deployment Monitoring

### Deployment Overview

See all groups' deployment status at a glance:

```bash
lexq deploy overview
```

Returns an array with each group's current version, last deployment type, and deployer.

### Deployment History

```bash
lexq deploy history --page 0 --size 20
lexq deploy history --group-id <gid>
lexq deploy history --types DEPLOY,ROLLBACK --start-date 2025-01-01
```

### Deployment Detail

```bash
lexq deploy detail --id <deploymentId>
```

Includes snapshot hash verification (`hashValid` field) to detect if a version was modified after deployment.

### Scheduled Deployment

A version with a future `effectiveFrom` can be armed to deploy itself at that time.

```bash
# Arm — the version must be ACTIVE (published) with a future effective start
lexq deploy schedule --group-id <gid> --version-id <vid> --memo "Q4 pricing"

# List all schedules (PENDING, EXECUTED, CANCELED, FAILED)
lexq deploy schedules --format table

# Cancel the pending schedule (the version itself is untouched)
lexq deploy unschedule --group-id <gid> --force
```

One pending schedule per group. A scheduled deployment goes live within 60 seconds after its
effective start. A manual deploy, rollback, undeploy, A/B test start, or group archive **cancels**
the pending schedule, and the schedule's `canceledReason` says which one.

A scheduled deployment uses exactly the rules that were scheduled. If they do not match when it
runs, it fails with `HASH_MISMATCH` and nothing is deployed.

When your organization has turned on the deploy gate, `lexq deploy schedule` rejects a version that lacks
a dry run, an Impact Simulation, or a verification (`P-071`). The gate is checked again when the
schedule runs, so a schedule made before the gate was turned on can fail then with `DEPLOY_ERROR`.
`lexq deploy gate` shows what is missing.

A `FAILED` schedule has `failedReason` and `failureDetail`, which says why. When the deploy gate stopped
it, `missingGateChecks` lists what the version lacked. LexQ does not retry a failed schedule.

## 4. Decision Provenance

Every execution is sealed with a `traceId`. Provenance answers "why did this decision happen"
deterministically — which rules fired, which lost, and to what.

```bash
lexq provenance get --trace-id <traceId>
```

Returns the decision, per-rule reason codes (`FINAL_WINNER`, `CONDITION_MISMATCH`, `MUTEX_PRIORITY_LOST`,
`GROUP_LIMIT_REACHED`, …), and the sealed version snapshot hash.

A rule that lost conflict resolution has status `BLOCKED` — unrelated to the `BLOCK` action, which writes the
`isBlocked` fact while its own rule stays `SELECTED`.

### PII Reveal Audit

Facts marked `isPii` are masked on every read surface. Unmasking is possible only in the console
and every reveal is recorded.

```bash
lexq provenance reveal-audits
```

Returns who revealed which fact of which trace, and when.

## 5. Decision Replay

Re-evaluate past executions against a candidate version to see what would have changed.

```bash
# Single decision
lexq replay decision --trace-id <traceId> --version-id <candidateVid>

# A date window, as an async job
lexq replay start --version-id <candidateVid> --from 2025-01-01 --to 2025-01-31
# --max-records caps the sample (hard cap 50k)
lexq replay get --id <jobId>
lexq replay list
lexq replay cancel --id <jobId> --force

# Export a finished job
lexq replay export --id <jobId> --as csv --output blast-radius.csv
```

Replay reports whether the outcome is `DETERMINISTIC` or `REPLAY_MAY_DIFFER` — the latter when the
original execution depended on values the replay cannot reproduce.

Only a `COMPLETED` job can be exported. Both formats carry the execution counts, the effect blast
radius and the changed samples, the last two with each action's parameters. In CSV, each of the
three is a separate section with fixed columns. JSON keeps the parameters as an object, including
any that have no CSV column.

`lexq replay get` lists changed samples only up to a limit, and the exported file can list more.
`changedCount` is how many decisions changed, and `exportedChangedCount` is how many of those the
file lists, which can be fewer.

## 6. Latency Profile

Per-rule latency distribution for a policy group.

```bash
lexq profile <groupId>

# Single-rule detail — distributions + 60s window series
lexq profile <groupId> --rule <ruleId>

# Defaults: live version, last 24h, cache HIT
lexq profile <groupId> --version-id <vid> --cache MISS \
  --from 2026-07-01T00:00:00Z --to 2026-07-02T00:00:00Z
```

`--from` / `--to` are ISO-8601 **instants** here (`2026-07-01T00:00:00Z`), unlike `replay start`
which takes `yyyy-MM-dd` days in the organization time zone.

`p50` / `p95` / `p99` are `null` until the sample is large enough to show them, and the engine
never estimates a withheld one. `lexq profile --help` lists the thresholds, and `n` is always
present. A rule whose sample is under 100 is never flagged.

## Agent Monitoring Workflow

```bash
# 1. Check overall health
lexq history stats

# 2. If failure rate is high, investigate
lexq history list --status ERROR --page 0 --size 10

# 3. For a specific bad decision, get the deterministic why
lexq provenance get --trace-id <traceId>

# 4. Check for system failures (covers 7 days back by default; add --start-date for older ones)
lexq logs list --status PENDING --page 0 --size 10

# 5. Inspect a failure. Once the cause is fixed, an admin resolves it in the console
lexq logs get --id <logId>

# 6. Verify deployment integrity
lexq deploy overview
```