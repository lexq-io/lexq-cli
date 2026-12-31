---
name: lexq-simulation
description: Testing a LexQ policy version with the lexq CLI before it goes live, including fact requirements, dry runs, Dry Run Compare between two versions, Impact Simulation on past executions or an uploaded dataset, verification of every input the version can receive, and the deploy gate. Use before publishing or deploying a version, when checking what a rule change would do, or when a deployment is rejected with P-071.
---

# LexQ CLI — Simulation & Testing

> **Prerequisite:** Read `lexq-shared/SKILL.md` first.

## Overview

LexQ has these ways to test a version before it goes live:

| Tool                | Scope                               | When to Use                            |
|---------------------|-------------------------------------|----------------------------------------|
| **Dry Run**         | Single input                        | Quick validation of one scenario       |
| **Dry Run Compare** | Single input, two versions          | Side-by-side version comparison        |
| **Verification**    | Every input the version can receive | Finding the cases your dry runs missed |
| **Simulation**      | Batch (historical data)             | Full regression test before deploy     |

**Golden rule:** Always dry-run and verify before publishing, always simulate before deploying to production.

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
| `ACTION_ERROR`        | Action execution failed (e.g. a null in a calculation)   |
| `ENGINE_ERROR`        | Internal engine failure                                  |

If a rule you expect never appears in `decisionTraces`, use `lexq rules list` to check that it is enabled. A dry run
evaluates the version you name even outside its effective period (`effectiveFrom` to `effectiveTo`).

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

An execution or dry run fails before any rule is evaluated if it leaves out a fact that an enabled
rule reads (`P-015`), so `FACT_NOT_PROVIDED` is rare in a trace. It also fails if such a fact is
registered and its value has the wrong type (`P-060`) or is outside its value domain (`P-052`). For
a published version, both checks use the fact definitions from the time it was published.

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

| Type         | Source           | Description                                                          |
|--------------|------------------|----------------------------------------------------------------------|
| `HISTORICAL` | `EXECUTION_LOGS` | Replay past executions from a date range                             |
| `MANUAL`     | `REQUEST_BODY`   | Put the records in `dataset.manualData`, one set of facts per record |
| `UPLOADED`   | `UPLOADED_FILE`  | Reference an uploaded dataset by `path`                              |

```json
"dataset": {
  "type": "MANUAL",
  "source": "REQUEST_BODY",
  "manualData": [{ "paymentAmount": 150000 }]
}
```

`manualData` outside `dataset` is ignored, and the simulation then processes 0 records.

`HISTORICAL` takes `from` / `to` as `yyyy-MM-dd`, whole days in the organization time zone, both
inclusive.

### File Upload Dataset

```bash
# 1. Download template (optional). If step 3 will name a baseline, add --baseline-version-id <id>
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

The template has an example value for each fact that the version requires and for each fact that only
the baseline version reads. Without `--baseline-version-id`, that baseline is the version a simulation
compares with when `baselinePolicyVersionId` is omitted.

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

| Status      | Meaning                                               |
|-------------|-------------------------------------------------------|
| `PENDING`   | Queued                                                |
| `RUNNING`   | In progress (`progress` field shows 0–100)            |
| `COMPLETED` | Done — results available                              |
| `FAILED`    | An error occurred. See `errorCode` and `errorMessage` |
| `CANCELED`  | Manually canceled                                     |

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
  "baselineFactIssues": { "affectedRecords": 0, "factKeys": [] },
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

`baselineFactIssues.affectedRecords` counts the processed records in which a fact that only the
baseline version reads is missing or has the wrong type, and `factKeys` lists those facts. When the
count is above 0, the comparison may be inaccurate. Run the simulation again with data that has valid
values for those facts.

## 5. Verification

A dry run shows the result of one input. A verification considers every input the execution API
accepts for the version, and looks for inputs that match no rule, rules that no input can match,
rule pairs whose order may change the result, and rules that match but never fire.

### Start Verification

```bash
lexq verify start --version-id <vid>
# → returns a verificationId
```

It takes a DRAFT or a published version and checks its enabled rules. Verify the draft, while you
can still change the rules. A verification is not billed and does not count toward the plan's usage.

### Check Verification Status (Poll)

```bash
lexq verify status --id <verificationId>
```

Verification is async. Poll until `status` is `COMPLETED` or `FAILED`.

| Status      | Meaning                                               |
|-------------|-------------------------------------------------------|
| `PENDING`   | Queued                                                |
| `RUNNING`   | In progress                                           |
| `COMPLETED` | Done. `summary` has the counts, `report` the details  |
| `FAILED`    | An error occurred. See `errorCode` and `errorMessage` |

### Reading a Verification Report

- `gap`: whether some input matches no rule. No action runs for such an input.
- `rules`: every enabled rule, with its `reach`.
- `conflicts`: rule pairs that can fire on the same input and whose order may change the result.
  `keys` lists the facts that can make the order matter: a fact that both rules change, or one that
  a rule changes and an action of the other reads. `firstRuleId` runs first. Two rules that change
  the same fact are not always listed: without rounding, 10% off and 20% off the same price give the
  same result in either order, so they are listed only if at least one of them rounds its result. In
  a mutex group the order also decides which rules fire. That alone is not a finding here.
- `alwaysLosingRules`: rules that some input matches but that never fire, because earlier rules in
  the same mutex group always win. It is `null` when the verification ran before this check was
  added; verify again then.
- `inputBlock`: set when the version cannot accept any input, for example because a rule requires a
  fact name that LexQ reserves. Nothing else is checked then.

`witness` is an input that shows the finding: in `gap`, one that no rule matches; in a conflict, one
that fires both rules. Use it as the `facts` of a dry run to try it. `witnessOmitted` is `true`
when an input was found but could not be included.

To see what swapping a pair changes, clone the version, swap the two rules in the clone, and run a
Dry Run Compare of both versions with the `witness` and with realistic inputs that fire both rules.
Equal results do not prove that the order never matters: with rounding, for example, only some
amounts differ. For a pair in a `MAX_N` mutex group, also try an input that matches more rules of
the group than `mutexLimit`, because the order then decides which of them fire. When other rules run
between the two, the swap also moves both rules past them, and that alone can cause a difference.
Delete the clone afterwards.

### Gap Outcomes

The expected type of a fact is the type it is registered with or, for an unregistered fact, one its
conditions can compare.

| Outcome     | Meaning                                                                                                                            |
|-------------|------------------------------------------------------------------------------------------------------------------------------------|
| `NO_GAP`    | Every input matches a rule                                                                                                         |
| `VALUE_GAP` | Some input matches no rule although every fact has a value of the expected type                                                    |
| `NULL_GAP`  | Some input with a null fact matches no rule, but every input whose facts all have a value of the expected type matches one         |
| `KIND_GAP`  | Only in older results, so verify again: some input matched no rule because an unregistered fact did not have the expected type     |
| `UNKNOWN`   | Undecided                                                                                                                          |

Only one gap is reported, `VALUE_GAP` before `NULL_GAP`, and its `witness` is one example: other
inputs can match no rule too. Verify again after closing a gap.

When the user wants to keep a `VALUE_GAP`, see what else matches no rule before you acknowledge it.
Clone the version, add a rule to the clone for exactly the inputs that are meant to match no rule,
such as amounts under 500, and verify the clone. If its `report.gap` still shows a gap, show the
user that input too. If they want to keep that gap as well, add a rule for it to the clone and
verify again, until the clone shows no `VALUE_GAP`. Delete the clone afterwards.

This does not prove that every other input matches a rule, so tell the user that others may match
none. A clone uses the current fact definitions, so it can accept inputs that a published version
rejects, and the other way around. And there may be no rule for exactly the intended inputs:
`CONTAINS`, for example, has no opposite operator. Adding one rule per example then never ends, and
a wider rule can hide another gap.

With `NULL_GAP`, `nullFields` lists each fact for which a null alone is enough. It can be empty when
several must be null together, and incomplete when `unknownReason` is set.

A `SINGLE` condition on a null fact never matches. To cover inputs with a null fact, add a last rule
whose condition is a GROUP without children:
`{ "type": "GROUP", "operator": "AND", "children": [] }`. It matches every input, so on its own it
fires for every input.

To have it fire only when certain other rules do not match, put it after them in the same
`EXCLUSIVE` mutex group: only the first rule of the group that matches fires. Put only alternatives
in that group, such as one rule per customer tier. A rule that has to fire together with them, such
as free shipping on top of a discount, stays outside, because the group would keep it from firing
when a tier rule matches. Make the change in a clone, and run a Dry Run Compare of both versions.

The action of the last rule must not calculate with the null fact: `MUTATE_FACT` on a null fact fails
the request with `ACT-037`. See
[When an Input Is Null](https://docs.lexq.io/guides/policy-rules#when-an-input-is-null).

Sending `null` is different from leaving the fact out. A request without it fails with `P-015` before
any rule is evaluated.

### Rule Reach

`REACHABLE` (some input matches the rule), `UNREACHABLE` (no input matches it, so it never fires),
`UNKNOWN` (undecided)

### Undecided Results

A result with an `unknownReason` is undecided, except a `NULL_GAP` (see above). An undecided result
means neither that a problem exists nor that it does not.

| Reason                 | Meaning                                                                               |
|------------------------|---------------------------------------------------------------------------------------|
| `CHECK_TIMEOUT`        | The check ran out of time                                                             |
| `CHECK_RESOURCE_LIMIT` | The check reached its computation limit                                               |
| `JOB_DEADLINE`         | The verification ran out of time                                                      |
| `MEMORY_LIMIT`         | The verification ran out of memory                                                    |
| `SOLVER_INCOMPLETE`    | The check could not reach an answer                                                   |
| `SOLVER_ERROR`         | An error occurred during the verification                                             |
| `CONDITION_TOO_LARGE`  | A condition has text that is too long to check. Verifying again gives the same answer |

For any reason but the last, verifying again may decide the result.

### Acknowledge a Verification

To fix a finding, change the rules (in a new version if this one is published) and verify again. If
the user decides to keep the rules as they are, acknowledge the verification with the user's
reason:

```bash
# Asks for confirmation on a terminal. Without one, pass --force.
lexq verify acknowledge --id <verificationId> \
  --reason "Guest orders get no discount on purpose" --force
```

**The decision is the user's.** Show them each finding and undecided result first, and pass the
reason they give. The acknowledgement covers every input that matches no rule, not only the
`witness` in the report: see [Gap Outcomes](#gap-outcomes). The reason, who acknowledged it, and the
time stay with the verification and cannot be changed or removed. Only a `COMPLETED` verification
that ran every check and has findings or undecided results can be acknowledged (`AN-054`), and only
once (`AN-055`).

The deploy gate then counts the verification, unless it ran before a change in how LexQ evaluates
conditions. If it ran on a draft, it counts as long as the rules and the facts they read stay the
same until publishing. After a change, verify again, and show the user the new result before you
acknowledge it.

### List and Export Verifications

```bash
lexq verify list --version-id <vid>
lexq verify export --id <verificationId> --as json --output verification.json
```

`--as csv` writes a section for each part of the result, with rule names, and leaves out the inputs
found. Only a `COMPLETED` verification can be exported.

## 6. Deploy Gate

The deploy gate is a setting of the organization. When it is on, only a version with all of these
can be deployed, scheduled, or started as the test version of an A/B test. Any other version is
rejected with `P-071`.

| Requirement    | What counts                                                                                                            |
|----------------|------------------------------------------------------------------------------------------------------------------------|
| `DRY_RUN`      | A successful dry run of the version. A Dry Run Compare counts for both of its versions                                 |
| `SIMULATION`   | A completed Impact Simulation with the version as `policyVersionId` (not the baseline) and at least 1 processed record |
| `VERIFICATION` | A completed verification that ran every check. If it has findings or undecided results, it must also be acknowledged   |

A run counts only for the version it ran on, not for a clone of it. One made on the draft still
counts after publishing if the rules and the facts they read did not change in between. Deleting or
moving a disabled rule can count as a change.

When LexQ changes how it evaluates conditions, verifications from before the change no longer count,
so verify the version again.

A `HISTORICAL` simulation processes 0 records when the group has no executions to replay, so use a
`MANUAL` or `UPLOADED` dataset before the first deployment of a group.

```bash
# What does this version still need?
lexq deploy gate --group-id <gid> --version-id <vid>
```

- `enabled`: whether the gate is on. When it is off, `missing` blocks nothing.
- `snapshotHash`: `null` when the draft's rules cannot be published as they are, for example because
  none is enabled. `missing` then lists everything, so fix the rules first.
- `missing`: what the version still lacks.
- `unresolvedVerificationId`: set when `VERIFICATION` is missing only because the latest completed
  verification of these rules has findings or undecided results that are not acknowledged, or did not
  run every check.

The gate never blocks publish, rollback, undeploy, or the return to an earlier version when the live
version's effective period ends. An organization admin turns it on or off in the console:
Settings → Organization (https://console.lexq.io/settings/organization).

## Agent Workflow: Validate Before Deploy

```bash
# 1. Check what facts the version needs
lexq analytics requirements --group-id <gid> --version-id <vid>

# 2. Dry-run with representative inputs
lexq analytics dry-run --version-id <vid> --debug --json '{
  "facts": { "paymentAmount": 150000, "customerTier": "VIP" }
}'

# 3. Check every input the version can receive. Poll until COMPLETED or FAILED, then read the
#    findings. Fix the ones that are not intended, then dry-run and verify again. Before you keep a
#    VALUE_GAP, see what else matches no rule (Gap Outcomes, above). Acknowledge the rest with the
#    user's reason
lexq verify start --version-id <vid>
lexq verify status --id <verificationId>

# 4. If both look good, publish
lexq deploy publish --group-id <gid> --version-id <vid> --memo "Validated by agent"

# 5. Run simulation comparing new vs. current live version
lexq analytics simulation start --json '{
  "policyVersionId": "<newVersionId>",
  "dataset": { "type": "HISTORICAL", "source": "EXECUTION_LOGS", "from": "2025-01-01", "to": "2025-01-31" },
  "options": {
    "baselinePolicyVersionId": "<currentLiveVersionId>",
    "includeRuleStats": true,
    "metricConfig": { "targetVariable": "paymentAmount__delta", "aggregationType": "SUM" }
  }
}'

# 6. Poll until complete
lexq analytics simulation status --id <simId>

# 7. If results acceptable, deploy
lexq deploy live --group-id <gid> --version-id <newVersionId> --memo "Simulation passed"
```