---
name: lexq-simulation
description: Testing a LexQ policy version with the lexq CLI before it goes live, including fact requirements, dry runs, Dry Run Compare between two versions, and Impact Simulation on past executions or an uploaded dataset. Use before publishing or deploying a version, or when checking what a rule change would do.
---

# LexQ CLI — Simulation & Testing

> **Prerequisite:** Read `lexq-shared/SKILL.md` first.

## Overview

LexQ provides three levels of pre-deploy validation:

| Tool                | Scope                      | When to Use                        |
|---------------------|----------------------------|------------------------------------|
| **Dry Run**         | Single input               | Quick validation of one scenario   |
| **Dry Run Compare** | Single input, two versions | Side-by-side version comparison    |
| **Simulation**      | Batch (historical data)    | Full regression test before deploy |

**Golden rule:** Always dry-run before publishing, always simulate before deploying to production.

## 1. Requirements Analysis

Before testing, check what facts a version expects:

```bash
lexq analytics requirements --group-id <gid> --version-id <vid>
```

Response includes:

```json
{
  "groupId": "...",
  "versionId": "...",
  "versionNo": 3,
  "requiredFacts": [
    {
      "key": "paymentAmount",
      "type": "NUMBER",
      "required": true,
      "usedBy": [
        "VIP Discount",
        "Premium Block"
      ]
    },
    {
      "key": "customerTier",
      "type": "STRING",
      "required": true,
      "usedBy": [
        "VIP Discount"
      ]
    }
  ],
  "exampleRequest": {
    "facts": {
      "paymentAmount": 0,
      "customerTier": ""
    },
    "contexts": {
      "reqTime": "2026-01-01T00:00:00Z"
    }
  }
}
```

**Always run this before dry-run.** Copy `exampleRequest.facts` as your starting template and fill in real values.

`exampleRequest.contexts` does not include `trafficKey`, whether or not the group has an A/B test
running. The `reqTime` in it is a sample value that the engine does not require. Live execution
requests against a group with a running test still need `contexts.trafficKey`, or the test version
receives no traffic. See the A/B testing section of the groups skill. Dry-run is unaffected,
because it always evaluates the version you name and routing never applies.

## 2. Dry Run (Single Input)

Test a single set of facts against a version:

```bash
lexq analytics dry-run --version-id <vid> --json '{
  "facts": {
    "paymentAmount": 150000,
    "customerTier": "VIP"
  }
}'
```

The request body can also carry `contexts` next to `facts`, as an execution request does.

### Options

| Flag            | Description                                         | Default |
|-----------------|-----------------------------------------------------|---------|
| `--debug`       | Include execution traces (which rules matched, why) | `false` |
| `--file <path>` | Read request body from file instead of `--json`     | —       |

### Recommended: Always Use `--debug`

```bash
lexq analytics dry-run --version-id <vid> --debug --json '{
  "facts": { "paymentAmount": 150000, "customerTier": "VIP" }
}'
```

Dry run has no side effects — actions only mutate the fact map in memory. There is nothing
external to mock.

### Response Structure

```json
{
  "versionNo": 3,
  "latencyMs": 12,
  "inputFacts": {
    "paymentAmount": 150000,
    "customerTier": "VIP"
  },
  "inputContexts": {},
  "mutatedFacts": {
    "paymentAmount": 135000
  },
  "generatedVariables": {
    "paymentAmount__delta": -15000
  },
  "executionTraces": [
    {
      "policyGroupId": "...",
      "policyVersionId": "...",
      "ruleId": "...",
      "ruleName": "VIP 10% Discount",
      "matched": true,
      "matchExpression": "(customerTier == 'VIP') && (paymentAmount >= 100000)",
      "generatedActions": [
        {
          "type": "MUTATE_FACT",
          "parameters": {
            "targetVar": "paymentAmount",
            "method": "PERCENTAGE",
            "operator": "SUB",
            "operand": 10
          }
        }
      ]
    }
  ],
  "decisionTraces": [
    {
      "ruleId": "...",
      "ruleName": "VIP 10% Discount",
      "policyGroupId": "...",
      "policyVersionId": "...",
      "status": "SELECTED",
      "reasonCode": "FINAL_WINNER",
      "reasonDetail": null
    }
  ]
}
```

- `inputContexts` — the `contexts` object sent with the request, or `{}` when none was sent
- `mutatedFacts` — input facts changed by rule actions (e.g., `MUTATE_FACT` reduces `paymentAmount`)
- `generatedVariables` — keys that rule actions added (such as a `SET_FACT` target the request did not send), plus
  `{targetVar}__delta` for each `MUTATE_FACT` target whose value changed. The delta is the final value minus the value
  sent. A fact changed only by `SET_FACT` or `BLOCK` gets no `__delta`.
- `generatedActions` — the rule's actions as written, listed even for a rule with `matched: false`. They ran only when
  the rule's `status` in `decisionTraces` is `SELECTED`.

### Reading Decision Traces

Each trace carries a `status` (what happened) and a `reasonCode` (why).

| Status     | Meaning                                                                         |
|------------|---------------------------------------------------------------------------------|
| `SELECTED` | Rule matched and its actions fired                                              |
| `NO_MATCH` | Condition did not match, or could not be evaluated                              |
| `BLOCKED`  | Matched but lost conflict resolution — see `reasonCode` for which round and why |
| `ERROR`    | Action execution failed                                                         |

`BLOCKED` is unrelated to the `BLOCK` action. A `BLOCK` action writes the `isBlocked` fact and its own rule stays
`SELECTED`; `BLOCKED` means the rule was dropped by activation-group or mutex competition.

### Reading Reason Codes

| Code                  | Meaning                                                  |
|-----------------------|----------------------------------------------------------|
| `FINAL_WINNER`        | Successfully executed                                    |
| `CONDITION_MISMATCH`  | Condition not satisfied, or could not be evaluated       |
| `MUTEX_PRIORITY_LOST` | Another rule in the same mutex group had higher priority |
| `MUTEX_LIMIT_REACHED` | Mutex group's max rules already fired                    |
| `GROUP_PRIORITY_LOST` | Another group in the same activation group won           |
| `GROUP_LIMIT_REACHED` | Group's `executionLimit` reached                         |
| `ACTION_ERROR`        | Action execution failed (e.g. required fact absent)      |
| `ENGINE_ERROR`        | Internal engine failure                                  |

A version outside its effective date range is filtered **before** evaluation — no trace is produced for it at all. If a
rule you expect never appears in `decisionTraces`, check the version's `effectiveFrom` / `effectiveTo` with
`lexq versions get`.

#### `reasonDetail` on unevaluable conditions

`CONDITION_MISMATCH` covers two different things, distinguished by `reasonDetail`:

- **empty** — the condition was evaluated and did not match
- **`Evaluation error: <code>`** — the condition could not be evaluated at all

Each code says **who fixes it**.

| Code                           | Who fixes it | Meaning                                                    |
|--------------------------------|--------------|------------------------------------------------------------|
| `FACT_NOT_PROVIDED`            | the caller   | The rule reads a fact the request did not include          |
| `FACT_TYPE_MISMATCH`           | the caller   | The value sent has the wrong type for the condition        |
| `CONDITION_VALUE_TYPE_INVALID` | the author   | The literal stored in the rule is wrong for its operator   |
| `MALFORMED_RULE`               | nobody       | The stored rule is structurally invalid. Report it         |

`CONDITION_VALUE_TYPE_INVALID` is worth escalating. The right-hand side of a condition belongs
to the rule, not to your request, so changing the payload will not help — the rule fails the
same way for every caller.

A rule from another group referencing facts you did not send yields `FACT_NOT_PROVIDED` — this
is normal, not an error.

## 3. Dry Run Compare

Compare how two versions evaluate the same input:

```bash
lexq analytics dry-run-compare --json '{
  "facts": { "paymentAmount": 150000, "customerTier": "VIP" },
  "versionIdA": "<baselineVersionId>",
  "versionIdB": "<candidateVersionId>"
}'
```

Useful for validating that changes in a new version produce expected differences.

## 4. Impact Simulation

Run a full regression test against historical execution data:

### Start Simulation

```bash
lexq analytics simulation start --json '{
  "policyVersionId": "<targetVersionId>",
  "dataset": {
    "type": "HISTORICAL",
    "source": "EXECUTION_LOGS",
    "from": "2025-01-01",
    "to": "2025-01-31"
  },
  "options": {
    "includeRuleStats": true,
    "maxRecords": 10000,
    "baselinePolicyVersionId": "<currentLiveVersionId>",
    "metricConfig": {
      "targetVariable": "paymentAmount__delta",
      "aggregationType": "SUM"
    }
  }
}'
```

The baseline can be any version of the same group that hasn't been deleted, drafts included. When
`baselinePolicyVersionId` is omitted, the group's live version is the baseline; for the fallbacks,
see [Choosing the Baseline](https://docs.lexq.io/guides/simulation#choosing-the-baseline).

### Dataset Types

| Type         | Source           | Description                               |
|--------------|------------------|-------------------------------------------|
| `HISTORICAL` | `EXECUTION_LOGS` | Replay past executions from a date range  |
| `MANUAL`     | `REQUEST_BODY`   | Provide `manualData` array in the request |
| `UPLOADED`   | `UPLOADED_FILE`  | Reference an uploaded dataset by `path`   |

`HISTORICAL` takes `from` / `to` as `yyyy-MM-dd`, whole days in the organization time zone, both
inclusive.

### File Upload Dataset

```bash
# 1. Download template (optional)
lexq analytics dataset template \
  --group-id <gid> --version-id <vid> --as csv --output template.csv

# 2. Upload dataset
lexq analytics dataset upload --file ./my-data.csv
# → returns a path. Pass it to simulation start unchanged.

# 3. Start simulation with uploaded path
lexq analytics simulation start --json '{
  "policyVersionId": "<vid>",
  "dataset": {
    "type": "UPLOADED",
    "source": "UPLOADED_FILE",
    "path": "<path returned by dataset upload>"
  },
  "options": { "includeRuleStats": true, "maxRecords": 10000 }
}'
```

**CSV format:** Header row with fact keys, data rows with values. Types auto-detected. A cell holding a
JSON array, such as `["gold","vip"]`, is read as a list; quote the cell, as CSV requires for a value with
commas.
**JSON format:** Array of objects `[{"key": "value"}, ...]`

Dataset files can be up to 10 MB. Over MCP, the local server (`lexq serve --mcp`) has
`lexq_dataset_upload_file`, which takes the absolute path of a `.csv` or `.json` file and reads it from
disk. The hosted server has only `lexq_dataset_upload`, which takes the content inline and suits small
datasets. For a larger file there, upload it with the command above and pass the returned `path`.

### Check Status (Poll)

```bash
lexq analytics simulation status --id <simulationId>
```

Simulation is async. Poll until `status` is `COMPLETED`, `FAILED` or `CANCELED`.

| Status      | Meaning                                    |
|-------------|--------------------------------------------|
| `PENDING`   | Queued                                     |
| `RUNNING`   | In progress (`progress` field shows 0–100) |
| `COMPLETED` | Done — results available                   |
| `FAILED`    | Error occurred                             |
| `CANCELED`  | Manually canceled                          |

### List Simulations

```bash
lexq analytics simulation list --page 0 --size 20
lexq analytics simulation list --status COMPLETED --from 2025-01-01 --to 2025-01-31
```

### Cancel Simulation

```bash
# Asks for confirmation on a terminal. Without one, pass --force.
lexq analytics simulation cancel --id <simulationId> --force
```

### Export Results

```bash
lexq analytics simulation export --id <simulationId> --as json
lexq analytics simulation export --id <simulationId> --as csv --output results.csv
```

## Simulation Response (COMPLETED)

```json
{
  "simulationId": "...",
  "status": "COMPLETED",
  "summary": {
    "totalRecords": 10000,
    "processedRecords": 10000,
    "errorRecords": 0,
    "matchedRecords": 8300,
    "executionTimeMs": 3200,
    "matchRate": 83.0
  },
  "metricSummary": {
    "targetVariable": "paymentAmount__delta",
    "aggregationType": "SUM",
    "baselineValue": -5000000,
    "simulatedValue": -7200000,
    "delta": -2200000,
    "deltaPercentage": 44.0,
    "distribution": {
      "changedRecords": 8700,
      "increasedRecords": 400,
      "decreasedRecords": 8300,
      "largestIncrease": 1500,
      "largestDecrease": -2000,
      "measuredRecords": 8300
    }
  },
  "policyImpact": {
    "policyVersionId": "...",
    "comparison": {
      "baselineVersionId": "...",
      "difference": {
        "matchedCountDelta": -400,
        "matchedRateDelta": -4.0,
        "metricValueDelta": -2200000
      }
    }
  },
  "decisionChanges": {
    "changedRecords": 8700,
    "effects": [
      {
        "action": {
          "type": "MUTATE_FACT",
          "parameters": { "targetVar": "paymentAmount", "method": "PERCENTAGE", "operator": "SUB", "operand": 10 }
        },
        "direction": "REMOVED",
        "recordCount": 8700
      },
      {
        "action": {
          "type": "MUTATE_FACT",
          "parameters": { "targetVar": "paymentAmount", "method": "PERCENTAGE", "operator": "SUB", "operand": 15 }
        },
        "direction": "ADDED",
        "recordCount": 8300
      }
    ]
  },
  "ruleStats": [
    {
      "ruleId": "...",
      "ruleName": "VIP Discount",
      "matchedCount": 5000,
      "metricValue": -3000000
    }
  ]
}
```

`deltaPercentage` is `delta` divided by `baselineValue`, times 100, so it is positive here although
the sum fell.

`decisionChanges` counts the records whose decision changed, which can happen while the metric stays
the same. A record where one action replaced another counts toward the `REMOVED` entry for the old
action and the `ADDED` entry for the new one. It is `null` without a baseline and in the other cases
listed in [Reading Decision Changes](https://docs.lexq.io/guides/simulation#reading-decision-changes).

## Agent Workflow: Validate Before Deploy

```bash
# 1. Check what facts the version needs
lexq analytics requirements --group-id <gid> --version-id <vid>

# 2. Dry-run with representative inputs
lexq analytics dry-run --version-id <vid> --debug --json '{
  "facts": { "paymentAmount": 150000, "customerTier": "VIP" }
}'

# 3. If dry-run looks good, publish
lexq deploy publish --group-id <gid> --version-id <vid> --memo "Validated by agent"

# 4. Run simulation comparing new vs. current live version
lexq analytics simulation start --json '{
  "policyVersionId": "<newVersionId>",
  "dataset": { "type": "HISTORICAL", "source": "EXECUTION_LOGS", "from": "2025-01-01", "to": "2025-01-31" },
  "options": {
    "baselinePolicyVersionId": "<currentLiveVersionId>",
    "includeRuleStats": true,
    "metricConfig": { "targetVariable": "paymentAmount__delta", "aggregationType": "SUM" }
  }
}'

# 5. Poll until complete
lexq analytics simulation status --id <simId>

# 6. If results acceptable, deploy
lexq deploy live --group-id <gid> --version-id <newVersionId> --memo "Simulation passed"
```