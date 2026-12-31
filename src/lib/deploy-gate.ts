import { CONSOLE_URL } from '@/lib/console';
import { withNotes } from '@/lib/enum-notes';
import type { DeployGateCheck } from '@/types/enums';

/*
 * What the deploy gate asks of a version. Each note appears in the help of a command and in the
 * description of the MCP tool that mirrors that command.
 */

const CHECK_NOTES = {
  DRY_RUN: 'a dry run',
  SIMULATION: 'an Impact Simulation',
  VERIFICATION: 'a verification',
} satisfies Record<DeployGateCheck, string>;

/** The checks in the words of a sentence: "a dry run, …, and a verification", or with "or". */
const checks = (type: 'conjunction' | 'disjunction') =>
  new Intl.ListFormat('en', { type }).format(Object.values(CHECK_NOTES));

/** For the commands and tools that put a version live. The caller adds where to see what is missing. */
export const GATE_REJECTION_NOTE = `When the organization's deploy gate is on, a version that lacks ${checks('disjunction')} is rejected (P-071).`;

export const GATE_SCHEDULE_NOTE =
  'The gate is checked again when the schedule runs, so a schedule made before the gate was turned on can fail then with DEPLOY_ERROR.';

export const GATE_NOTE = `The deploy gate is a setting of the organization. When it is on, only a version with ${checks('conjunction')} can be deployed, scheduled, or started as the test version of an A/B test. The gate never blocks publish, rollback, undeploy, or the return to an earlier version when the live version's effective period ends.`;

/** What each field of the deploy gate's answer says. */
export const GATE_FIELD_NOTES = {
  enabled: 'whether the gate is on. When it is off, missing blocks nothing.',
  snapshotHash:
    "null when the draft's rules cannot be published as they are, for example because none is enabled. missing then lists everything, so fix the rules first.",
  missing: `what the version still lacks: ${withNotes(CHECK_NOTES).join(', ')}.`,
  unresolvedVerificationId:
    'set when VERIFICATION is missing only because the latest completed verification of these rules has findings or undecided results that are not acknowledged, or did not run every check.',
};

export const GATE_COUNTING_NOTE =
  'A run counts only for the version it ran on, not for a clone of it. One made on the draft still counts after publishing if the rules and the facts they read did not change in between. A simulation with 0 processed records does not count, so a group without executions to replay needs a MANUAL or UPLOADED dataset. A verification with findings or undecided results counts once it is acknowledged. When LexQ changes how it evaluates conditions, verifications from before the change no longer count, so verify the version again.';

/** Only an organization admin signed in to the console can change the setting; an API key cannot. */
export const GATE_CONSOLE_NOTE = `An organization admin turns the gate on or off in the LexQ console: Settings → Organization (${CONSOLE_URL}/settings/organization).`;
