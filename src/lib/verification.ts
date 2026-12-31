import { withNotes } from '@/lib/enum-notes';
import type { GapOutcome, Reach } from '@/types/enums';
import type { VerificationReport } from '@/types/verify';

/*
 * What a verification looks for, how to read its result, and what acknowledging it means. Each note
 * appears in the help of a `lexq verify` command and in the description of the MCP tool that
 * mirrors that command.
 */

export const VERIFICATION_NOTE =
  'A dry run shows the result of one input. A verification considers every input the execution API accepts for the version, and looks for inputs that match no rule, rules that no input can match, rule pairs whose order may change the result, and rules that match but never fire.';

const GAP_NOTES = {
  NO_GAP: 'every input matches a rule',
  VALUE_GAP:
    'some input matches no rule although every fact has a value of the expected type: its registered type or, for an unregistered fact, one its conditions can compare',
  NULL_GAP:
    'some input with a null fact matches no rule, but every input whose facts all have a value of the expected type matches one',
  KIND_GAP:
    'only in older results, so verify again: some input matched no rule because an unregistered fact did not have the expected type',
  UNKNOWN: 'undecided',
} satisfies Record<GapOutcome, string>;

const REACH_NOTES = {
  REACHABLE: 'some input matches the rule',
  UNREACHABLE: 'no input matches it, so it never fires',
  UNKNOWN: 'undecided',
} satisfies Record<Reach, string>;

/** What each part of a verification's report says. */
export const REPORT_NOTES = {
  gap: `whether some input matches no rule. outcome is ${withNotes(GAP_NOTES).join('; ')}. Only one gap is reported, VALUE_GAP before NULL_GAP, and its witness is one example: other inputs can match no rule too. Verify again after closing a gap. With NULL_GAP, nullFields lists each fact for which a null alone is enough. It can be empty when several must be null together, and incomplete when unknownReason is set. A SINGLE condition on a null fact never matches, and MUTATE_FACT on a null fact fails with ACT-037. A rule whose condition is a GROUP without children matches every input. To have it fire only when certain other rules do not match, put it after them in the same EXCLUSIVE mutex group, which lets only its first matching rule fire. Rules that have to fire together cannot share such a group. Sending null is different from leaving the fact out: a request without it fails with P-015.`,
  rules: `every enabled rule. reach is ${withNotes(REACH_NOTES).join('; ')}.`,
  conflicts:
    'rule pairs that can fire on the same input and whose order may change the result. keys lists the facts that can make the order matter: a fact that both rules change, or one that a rule changes and an action of the other reads. firstRuleId runs first. Two rules that change the same fact are not always listed: without rounding, 10% off and 20% off the same price give the same result in either order, so they are listed only if at least one of them rounds its result. To see what swapping a pair changes, swap the two in a clone of the version and run a Dry Run Compare with the witness and with realistic inputs that fire both rules. Equal results do not prove that the order never matters: with rounding, for example, only some amounts differ. In a mutex group the order also decides which rules fire. That alone is not a finding here, so for a pair in a MAX_N group also try an input that matches more rules of the group than mutexLimit.',
  alwaysLosingRules:
    'rules that some input matches but that never fire, because earlier rules in the same mutex group always win. It is null when the verification ran before this check was added; verify again then.',
  inputBlock:
    'set when the version cannot accept any input, for example because a rule requires a fact name that LexQ reserves. Nothing else is checked then.',
} satisfies Record<keyof VerificationReport, string>;

export const WITNESS_NOTE =
  'witness is an input that shows the finding: one that no rule matches, or one that fires both rules of a pair. Use it as the facts of a dry run to try it. witnessOmitted is true when an input was found but could not be included.';

export const UNDECIDED_NOTE =
  'Except for NULL_GAP, a result with an unknownReason is undecided: it means neither that a problem exists nor that it does not. Verifying again may decide it, unless the reason is CONDITION_TOO_LARGE (a condition has text that is too long to check).';

export const RESOLVE_NOTE =
  "To fix a finding, change the rules (in a new version if this one is published) and verify again. If the person responsible for the rules decides to keep them as they are, acknowledge the verification with that person's reason.";

export const ACKNOWLEDGE_NOTE =
  'Acknowledging records that someone reviewed the findings and undecided results and will use the rules as they are. This covers every input that matches no rule, not only the witness in the report. The deploy gate then counts the verification, unless it ran before a change in how LexQ evaluates conditions. If it ran on a draft, it counts as long as the rules and the facts they read stay the same until publishing. The reason, who acknowledged it, and the time stay with the verification and cannot be changed or removed.';

export const OTHER_GAPS_NOTE =
  'To see what else matches no rule before acknowledging a VALUE_GAP, clone the version, add a rule to the clone for exactly the inputs that are meant to match no rule, and verify the clone. If it shows another VALUE_GAP and that one is intended too, add a rule for it and verify again. This does not prove that every other input matches a rule: a clone uses the current fact definitions, so it can accept inputs that a published version rejects, and the other way around, and there may be no rule for exactly the intended inputs (CONTAINS, for example, has no opposite operator).';

export const ACKNOWLEDGE_ONCE_NOTE =
  'Only a COMPLETED verification that ran every check and has findings or undecided results can be acknowledged (AN-054), and only once (AN-055).';
