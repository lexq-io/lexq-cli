import { withNotes } from '@/lib/enum-notes';
import type { GapOutcome, Reach } from '@/types/enums';
import type { VerificationReport } from '@/types/verify';

/*
 * What a verification looks for, how to read its result, and what acknowledging it means. Each note
 * appears in the help of a `lexq verify` command and in the description of the MCP tool that
 * mirrors that command.
 */

export const VERIFICATION_NOTE =
  'A dry run shows the result of one input. A verification considers every input the execution API accepts for the version, and looks for inputs that match no rule, rules that no input can match, rule pairs whose order changes the result, and rules that match but never fire.';

const GAP_NOTES = {
  NO_GAP: 'every input matches a rule',
  VALUE_GAP:
    'some input matches no rule although every fact has a value its conditions can compare',
  NULL_GAP: 'some input matches no rule, but only when a fact is null',
  KIND_GAP:
    'some input matches no rule, but only when a fact has a type its conditions cannot compare, such as text for a number',
  UNKNOWN: 'undecided',
} satisfies Record<GapOutcome, string>;

const REACH_NOTES = {
  REACHABLE: 'some input matches the rule',
  UNREACHABLE: 'no input matches it, so it never fires',
  UNKNOWN: 'undecided',
} satisfies Record<Reach, string>;

/** What each part of a verification's report says. */
export const REPORT_NOTES = {
  gap: `whether some input matches no rule. outcome is ${withNotes(GAP_NOTES).join('; ')}. With NULL_GAP, nullFields lists each fact for which a null alone is enough. It can be empty when several must be null together, and incomplete when unknownReason is set.`,
  rules: `every enabled rule. reach is ${withNotes(REACH_NOTES).join('; ')}.`,
  conflicts:
    'rule pairs whose order changes the result: some input fires both, and an action of one reads a fact that the other changes, or both write different values to the same fact. keys lists those facts, and firstRuleId runs first.',
  alwaysLosingRules:
    'rules that some input matches but that never fire, because earlier rules in the same mutex group always win. It is null when the verification ran before this check was added; verify again then.',
  inputBlock:
    'set when the version cannot accept any input, for example because a rule requires a fact name that LexQ reserves. Nothing else is checked then.',
} satisfies Record<keyof VerificationReport, string>;

export const WITNESS_NOTE =
  'witness is an input that shows the finding; use it as the facts of a dry run to try it. witnessOmitted is true when an input was found but could not be included.';

export const UNDECIDED_NOTE =
  'Except for NULL_GAP, a result with an unknownReason is undecided: it means neither that a problem exists nor that it does not. Verifying again may decide it, unless the reason is CONDITION_TOO_LARGE (a condition has text that is too long to check).';

export const RESOLVE_NOTE =
  'To fix a finding, change the rules (in a new version if this one is published) and verify again. If the rules are right as they are, acknowledge the verification with a reason.';

export const ACKNOWLEDGE_NOTE =
  'Acknowledging records that someone reviewed the findings and undecided results and will use the rules as they are. The deploy gate then counts the verification. The reason, who acknowledged it, and the time stay with the verification and cannot be changed or removed.';

export const ACKNOWLEDGE_ONCE_NOTE =
  'Only a COMPLETED verification that ran every check and has findings or undecided results can be acknowledged (AN-054), and only once (AN-055).';
