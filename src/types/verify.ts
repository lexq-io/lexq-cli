import type { GapOutcome, Reach, UnknownReason, VerificationStatus } from './enums';

// ══════════════════════════════════════════
// Request
// ══════════════════════════════════════════

export interface VerificationRequest {
  versionId: string;
}

export interface AcknowledgementRequest {
  reason: string;
}

// ══════════════════════════════════════════
// Response — Submit
// ══════════════════════════════════════════

export interface VerificationSubmitResponse {
  verificationId: string;
  status: VerificationStatus;
}

// ══════════════════════════════════════════
// Response — Summary
// ══════════════════════════════════════════

/** The counts of a completed verification. */
export interface VerificationSummary {
  /** Why the version cannot accept any input, or `null`. When set, no check ran. */
  inputBlockReason: string | null;
  gapOutcome: GapOutcome | null;
  /** The enabled rules that were checked. 0 when `inputBlockReason` is set. */
  ruleCount: number;
  unreachableRuleCount: number;
  conflictCount: number;
  /** Undecided results, all checks together. */
  unknownCount: number;
  /** `null` when the verification ran before this check was added. */
  alwaysLosingRuleCount: number | null;
}

// ══════════════════════════════════════════
// Response — Report
// ══════════════════════════════════════════

export interface VerificationReport {
  /** Why the version cannot accept any input, or `null`. When set, no check ran. */
  inputBlock: {
    reason: string;
    key: string | null;
    ruleId: string | null;
    ruleName: string | null;
  } | null;
  gap: {
    outcome: GapOutcome;
    /** The facts of an input that no rule matches. */
    witness: Record<string, unknown> | null;
    witnessOmitted: boolean;
    nullFields: string[];
    unknownReason: UnknownReason | null;
  } | null;
  /** Every enabled rule, in the order the rules run. */
  rules: Array<{
    ruleId: string;
    ruleName: string;
    reach: Reach;
    unknownReason: UnknownReason | null;
  }>;
  /** Only the pairs whose order may change the result, and the undecided ones. */
  conflicts: Array<{
    firstRuleId: string;
    secondRuleId: string;
    keys: string[];
    /** The facts of an input that both rules win on. */
    witness: Record<string, unknown> | null;
    witnessOmitted: boolean;
    unknownReason: UnknownReason | null;
  }>;
  /** `null` when the verification ran before this check was added. */
  alwaysLosingRules: Array<{
    ruleId: string;
    mutexGroup: string;
    unknownReason: UnknownReason | null;
  }> | null;
}

// ══════════════════════════════════════════
// Response — List and Detail
// ══════════════════════════════════════════

export interface VerificationListItem {
  verificationId: string;
  status: VerificationStatus;
  groupId: string;
  groupName: string;
  versionId: string;
  versionName: string;
  snapshotHash: string;
  /** `null` until the verification completes. */
  summary: VerificationSummary | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  acknowledgedByName: string | null;
  acknowledgedAt: string | null;
}

export interface VerificationResponse extends VerificationListItem {
  verifierVersion: string;
  limits: {
    memoryMegabytes: number;
    checkTimeoutMillis: number;
    checkResourceLimit: number;
    jobTimeoutMillis: number;
  };
  /** `null` until the verification completes. */
  report: VerificationReport | null;
  /** Why a FAILED verification stopped. `null` in every other status, like `errorMessage`. */
  errorCode: string | null;
  errorMessage: string | null;
  acknowledgedReason: string | null;
  acknowledgedBy: string | null;
}

// ══════════════════════════════════════════
// Response — Acknowledgement
// ══════════════════════════════════════════

export interface AcknowledgementResponse {
  verificationId: string;
  acknowledgedReason: string;
  acknowledgedBy: string;
  acknowledgedByName: string;
  acknowledgedAt: string;
}
