---
name: lexq-groups
description: Creating, updating, disabling, reordering, and deleting LexQ policy groups with the lexq CLI, plus conflict resolution between groups and A/B tests between policy versions. Use when creating or changing a policy group, reordering groups, or running an A/B test.
---

# LexQ CLI — Policy Groups

> **Prerequisite:** Read `lexq-shared/SKILL.md` first.

## Overview

A **Policy Group** is the top-level container. It holds versions (each containing rules), manages deployment state, and
controls conflict resolution when multiple groups interact.

## Status Lifecycle

| From       | To         | Reversible                        |
|------------|------------|-----------------------------------|
| `ACTIVE`   | `DISABLED` | yes — set status back to `ACTIVE` |
| `DISABLED` | `ACTIVE`   | —                                 |
| `ACTIVE`   | `ARCHIVED` | **no**                            |
| `DISABLED` | `ARCHIVED` | **no**                            |

- **ACTIVE** — executions are processed.
- **DISABLED** — production execution stops. Execution calls return `P-009` (403), and a composite call that includes
  the group is rejected in full. The live version and any A/B test are kept, and dry run, Impact Simulation, and
  Decision Replay keep working, so you can verify a fix before setting `ACTIVE` again.
- **ARCHIVED** — removed from execution. Reached only through `lexq groups delete`, not by setting `status` directly.

### Disable, Roll Back, or Undeploy?

| Situation                                                             | Use                    | Callers get                                                                                 |
|-----------------------------------------------------------------------|------------------------|---------------------------------------------------------------------------------------------|
| The previously deployed version is correct                            | `lexq deploy rollback` | Decisions from the previous version                                                         |
| This version has to leave production                                  | `lexq deploy undeploy` | `P-019` (400). Composite calls that include the group are rejected. A running A/B test ends |
| Stop now without knowing the cause, then resume with the same version | `status: DISABLED`     | `P-009` (403). Composite calls that include the group are rejected                          |

Do not disable a group for a planned end, such as a promotion with a known end date. Set the version's `effectiveTo`
instead. When that time passes, the group goes back to the version that was live before this one was deployed, or
further back if that one has also ended or been deleted, and calls keep working. It does not go back past an undeploy.
If there is no version to go back to, the group is undeployed. Composite calls that include a disabled or undeployed
group are rejected.

## CRUD Commands

### List Groups

```bash
lexq groups list
```

### Get Group Detail

```bash
lexq groups get --id <groupId>
```

Returns full detail including `activationMode`, `activationStrategy`, `executionLimit`, and A/B test state.

### Create Group

```bash
lexq groups create --json '{
  "name": "discount-policy",
  "description": "VIP discount rules",
  "activationMode": "NONE",
  "activationStrategy": "HIGHEST_PRIORITY",
  "status": "ACTIVE"
}'
```

**Required field:** `name`

`priority` is assigned by the server, not by you — new groups are appended last. Change the order
with `lexq groups reorder`. Priorities are 1-based (1 is highest).

**Optional fields with defaults:**

| Field                | Default            | Description                                        |
|----------------------|--------------------|----------------------------------------------------|
| `activationMode`     | `EXCLUSIVE` with an `activationGroup`, always `NONE` without one | Conflict resolution mode |
| `activationStrategy` | `HIGHEST_PRIORITY` | Strategy within the mode. Currently the only value |
| `executionLimit`     | `2` with `MAX_N`; always `1` with `EXCLUSIVE` and `null` with `NONE` | Max groups (not rules) that run in `MAX_N` mode |
| `activationGroup`    | `null`             | Logical group for cross-group conflict resolution  |
| `status`             | `ACTIVE`           | Initial status                                     |

Creating a group with an `activationGroup` and `activationMode: NONE`, or changing the `activationGroup` or
`activationMode` into that state, is rejected (`P-066`).

### Update Group

```bash
lexq groups update --id <groupId> --json '{
  "name": "updated-discount-policy",
  "description": "Updated description"
}'
```

Only include fields you want to change. Omitted fields are not modified, except that adding an `activationGroup` to a
group without one also sets `activationMode` to `EXCLUSIVE` unless you send it.

### Reorder Groups

Priorities are **tenant-wide**, not per activation group. Pass group IDs in desired order; the
server assigns 1, 2, 3, … (1…N continuous):

```bash
lexq groups reorder --group-ids "<gid_A>,<gid_B>,<gid_C>"
```

`activationGroup` is not affected — reorder changes priority only.

### Delete Group

```bash
# Asks for confirmation on a terminal. Without one, pass --force.
lexq groups delete --id <groupId> --force
```

**`delete` archives — it does not erase right away.** The group becomes `ARCHIVED` and stops
executing. If it was ever executed, deployed, or replayed, it is kept for audit, along with its
versions and rules. Otherwise it is permanently deleted after 30 days, together with its
versions, rules, simulations, and schedules. Deleting an already-archived group is a no-op.

A deployed group cannot be deleted (`P-020`). Undeploy it first with
`lexq deploy undeploy --group-id <gid> --memo "<reason>" --force`, which also ends a running A/B test.

Archiving cancels any pending scheduled deployment and closes the priority gap — remaining groups
are renumbered 1…N.

A deleted group no longer appears in `lexq groups list` and cannot be restored or changed.
Changing its settings, versions, or rules, starting an A/B test, and publishing, deploying,
rolling back, or scheduling a deployment all return `409` `P-059`. To start over, create a new
group.

**The name can be reused right away.** Records keep the group's ID and the name it had, so after
a new group takes the name, deployment history, scheduled deployments, execution history,
simulations, and replays can list two groups under that name. These records carry
`policyGroupArchivedAt`, the time the group was deleted (`null` if it has not been). In the
tables of `lexq deploy history`, `deploy schedules`, `history list`, and
`analytics simulation list` (`--format table`), a deleted group's name shows as
`(deleted) <name>`. To see one group's deployments or executions only, pass its ID to
`lexq deploy history --group-id` or `lexq history list --group-id`. For `history list`,
the window is the last 30 days unless you pass dates, so pass `--start-date` to see earlier
executions.

## Conflict Resolution

### Activation Mode (across groups in the same `activationGroup`)

| Mode        | Behavior                                                           |
|-------------|--------------------------------------------------------------------|
| `NONE`      | Every group runs. Always the mode without an `activationGroup`. |
| `EXCLUSIVE` | Only one group wins within the activation group. Default with an `activationGroup`. |
| `MAX_N`     | Up to `executionLimit` groups run. Omit it on create and the server sets 2. |

### Activation Strategy

| Strategy           | Behavior                                                                 |
|--------------------|--------------------------------------------------------------------------|
| `HIGHEST_PRIORITY` | Lowest priority number wins (1 is highest). Currently the only strategy. |

**Constraint:** All groups sharing the same `activationGroup` **must** use identical
`activationMode`, `activationStrategy`, and `executionLimit`. The API rejects mismatches with `P-011`.

Groups are selected by the priority order you set, not by comparing action values.

### Example: Exclusive Discount Groups

```bash
# Only one of these can fire per execution
lexq groups create --json '{
  "name": "vip-discount",
  "activationGroup": "discounts",
  "activationMode": "EXCLUSIVE",
  "activationStrategy": "HIGHEST_PRIORITY"
}'

lexq groups create --json '{
  "name": "seasonal-discount",
  "activationGroup": "discounts",
  "activationMode": "EXCLUSIVE",
  "activationStrategy": "HIGHEST_PRIORITY"
}'

# Groups are appended in creation order. Set it explicitly if it matters:
#   lexq groups reorder --group-ids "<vipGid>,<seasonalGid>"
```

## A/B Testing

Split traffic between the current live version and a test version.

### Traffic Identity Key

**Every execution request has to carry `contexts.trafficKey`.** That value decides the split. While
the traffic rate stays the same, a key value always reaches the same version for that group.

Send it in `contexts`, not in `facts`. Routing never reads `facts`. `contexts` used to be called
`context`, and a request that still sends `context` is rejected with `C-001` (400), even when its
value is empty or `null`. A request that sends any other field it does not take is rejected the
same way.

```json
{
  "facts": { "paymentAmount": 150000, "customerTier": "VIP" },
  "contexts": { "trafficKey": "customer-8f3a21" }
}
```

If the key is missing or empty, no request is ever assigned to the test version. The test still
reports as running and execution logs keep accumulating, so **the failure does not surface in the
response**. This is the most common reason a test sits at 0%.

Pick a value that is stable per experiment unit (a customer ID, a merchant ID, a session ID) and
opaque. The whole `contexts` object is stored in execution history, so send a hash or a surrogate
key rather than an email address. A value that changes every request, such as a request ID,
scatters one user across both versions and destroys the comparison.

Batch and composite requests carry `contexts` at the top level of the body, as a single request
does. A batch request has one `contexts` for all of its items, and every item runs on the same
version. An item takes only `facts`. If any item carries another field, such as `context` or
`contexts`, the whole request is rejected with `C-001` (400), even when that field is empty or
`null`.

### Start A/B Test

```bash
lexq groups ab-test start --group-id <groupId> --version-id <activeVersionId> --traffic-rate 30
```

`--traffic-rate` is the percentage (1–99) of traffic routed to the test version.

The test version must be a version of the same group, `ACTIVE` (published), and different from the live version. A
version from another group is rejected with `P-016`. A version that is not `ACTIVE`, whose effective start has not
arrived, or whose effective end has passed is rejected with `P-042`. When your organization has turned on the deploy
gate, a version that lacks a dry run, an Impact Simulation, or a verification is rejected with `P-071`;
`lexq deploy gate` shows what is missing.

Starting a test cancels any pending scheduled deployment for the group. If a test is already running, starting another
replaces its test version and traffic rate.

### Adjust Traffic

```bash
lexq groups ab-test adjust --group-id <groupId> --traffic-rate 50
```

### Stop A/B Test

```bash
# Asks for confirmation on a terminal. Without one, pass --force.
lexq groups ab-test stop --group-id <groupId> --force
```

This reverts all traffic to the main version. The test version remains ACTIVE but is no longer receiving traffic.

### A/B Test Workflow

```
1. Create two versions (v1 live, v2 DRAFT with changes)
2. Publish v2: lexq deploy publish --group-id <gid> --version-id <v2id> --memo "<memo>"
3. Confirm your execution requests send contexts.trafficKey
4. Start A/B: lexq groups ab-test start --group-id <gid> --version-id <v2id> --traffic-rate 10
5. Monitor: lexq history stats  (compare metrics)
6. Adjust traffic gradually: 10% → 30% → 50%
7. Promote winner: lexq deploy live --group-id <gid> --version-id <v2id> --memo "<memo>"
8. Stop test: lexq groups ab-test stop --group-id <gid> --force
```

## Common Patterns

### Check Before Creating

Always list existing groups first to avoid duplicates:

```bash
lexq groups list
lexq groups create --json '{"name": "discount-policy"}'
```

Group names are unique per tenant — a duplicate is rejected, not silently created. Listing first
lets you reuse the existing group instead of handling the error.

### Emergency Stop

```bash
lexq groups update --id <groupId> --json '{"status": "DISABLED"}'
```

This immediately stops production execution for the group. Dry run, Impact Simulation, and Decision Replay keep
working. No undeploy needed.