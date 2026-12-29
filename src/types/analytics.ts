import type {
  DecisionReasonCode,
  DecisionStatus,
  SimulationMetricType,
  SimulationStatus,
} from './enums';
import type { ActionDefinition } from './rules';
import type { LosslessNumber } from '@/lib/lossless-json';

// ══════════════════════════════════════════
// Shared Trace Types
// ══════════════════════════════════════════

export interface ExecutionTrace {
  policyGroupId: string;
  policyVersionId: string;
  ruleId: string;
  ruleName: string;
  matched: boolean;
  matchExpression: string;
  generatedActions: ActionDefinition[];
}

export interface DecisionTrace {
  ruleId: string;
  ruleName: string;
  policyGroupId: string;
  policyVersionId: string;
  status: DecisionStatus;
  reasonCode: DecisionReasonCode;
  reasonDetail: string | null;
}

// ══════════════════════════════════════════
// Dry Run
// ══════════════════════════════════════════

export interface DryRunRequest {
  facts: Record<string, unknown>;
  contexts?: Record<string, unknown>;
  includeDebugInfo: boolean;
}

export interface DryRunResponse {
  versionNo: number;
  latencyMs: number;
  inputFacts: Record<string, unknown>;
  /** The contexts sent with the request, or an empty object when none was sent. */
  inputContexts: Record<string, unknown>;
  mutatedFacts: Record<string, unknown>;
  generatedVariables: Record<string, unknown>;
  executionTraces: ExecutionTrace[];
  decisionTraces: DecisionTrace[];
}

// ══════════════════════════════════════════
// Requirements
// ══════════════════════════════════════════

export interface FactRequirementDto {
  key: string;
  type: string | null;
  displayName: string | null;
  description: string | null;
  required: boolean;
  usedBy: string[];
}

export interface RequirementsResponse {
  groupId: string;
  versionId: string;
  versionNo: number;
  requiredFacts: FactRequirementDto[];
  exampleRequest: {
    facts: Record<string, unknown>;
    contexts: Record<string, unknown>;
  };
}

// ══════════════════════════════════════════
// Simulation
// ══════════════════════════════════════════

// POST /simulations — just created (PENDING, minimal fields)
export interface SimulationStartResponse {
  simulationId: string;
  status: SimulationStatus;
  progress: number;
  createdAt: string;
}

// GET /simulations/{id} — full detail
export interface SimulationDetailResponse {
  simulationId: string;
  policyGroupId: string;
  policyGroupName: string;
  /** When the group was deleted, or `null` if it has not been. */
  policyGroupArchivedAt: string | null;
  targetVersionName: string | null;
  baselineVersionName: string | null;
  status: SimulationStatus;
  progress: number;
  summary: SimulationSummary | null;
  metricSummary: MetricSummary | null;
  policyImpact: PolicyImpact | null;
  decisionChanges: DecisionChanges | null;
  baselineFactIssues: BaselineFactIssues | null;
  ruleStats: RuleStat[] | null;
  sampleErrors: SimulationErrorSample[];
  /** Why a FAILED simulation stopped. `null` in every other status, like `errorMessage`. */
  errorCode: string | null;
  errorMessage: string | null;
  note: string | null;
  createdAt: string;
  completedAt: string | null;
}

export interface SimulationHistoryResponse {
  simulationId: string;
  policyGroupId: string;
  policyGroupName: string;
  /** When the group was deleted, or `null` if it has not been. */
  policyGroupArchivedAt: string | null;
  policyVersionId: string;
  baselinePolicyVersionId: string | null;
  targetVersionName: string | null;
  baselineVersionName: string | null;
  status: SimulationStatus;
  progress: number;
  totalRecords: number;
  errorRecords: number;
  /** A ratio, handled like {@link MetricSummary}'s `deltaPercentage`. */
  matchRate: number | LosslessNumber;
  note: string | null;
  createdAt: string;
  completedAt: string | null;
}

export interface SimulationSummary {
  totalRecords: number;
  processedRecords: number;
  errorRecords: number;
  matchedRecords: number;
  executionTimeMs: number;
  /** A ratio, handled like {@link MetricSummary}'s `deltaPercentage`. */
  matchRate: number | LosslessNumber;
}

/**
 * Aggregated metric values for one simulation.
 *
 * `baselineValue`, `simulatedValue` and `delta` are exact decimals. An average over a
 * repeating fraction, for one, carries more significant digits than an IEEE-754 double holds,
 * and reading the response preserves such a literal as a `LosslessNumber` rather than rounding
 * it. Render these three with `String()` or a template literal. A preserved number has no
 * `toFixed()`, and arithmetic on it silently rounds or throws.
 *
 * `toLocaleString()` is not interchangeable here. It is exact on a preserved number but rounds
 * a plain one to three decimal places, so mixing the two makes the printed precision depend on
 * how the engine happened to write the value.
 *
 * `deltaPercentage` is a ratio the engine reports as a floating-point value. It arrives as a
 * `LosslessNumber` when the engine writes it in a form JavaScript would not, such as `40.0`,
 * so a table formats it with `Number(x).toFixed()`. The JSON output prints it as it came.
 */
export interface MetricSummary {
  targetVariable: string;
  aggregationType: SimulationMetricType;
  baselineValue: number | LosslessNumber;
  simulatedValue: number | LosslessNumber;
  delta: number | LosslessNumber;
  deltaPercentage: number | LosslessNumber;
  distribution: MetricDistribution | null;
}

/**
 * How the change is spread across records.
 *
 * A single aggregate delta looks the same whether many records moved a little, one record moved
 * a lot, or large moves in both directions cancelled out. Those three carry very different risk
 * before a deploy, which is what these numbers separate.
 *
 * Every number here comes from one per-record difference: the target version's contribution
 * minus the baseline version's. Even for `AVG` that difference is the raw value rather than the
 * averaged one, because the record that moved most is a property of the variable itself.
 *
 * The field is `null` in two cases: when no baseline version was compared, and when the run
 * completed before this field existed.
 *
 * `measuredRecords` is not the denominator of the three change counts, because the two are
 * counted over different populations. The change counts run over every processed record and
 * treat an absent variable as zero. `measuredRecords` counts only records where the variable is
 * genuinely present in both versions. A record that has it in one version only is therefore
 * counted as changed but not as measured, so `changedRecords` can exceed `measuredRecords`.
 */
export interface MetricDistribution {
  /** Derived from `increasedRecords + decreasedRecords`; the engine sends it already summed. */
  changedRecords: number;
  increasedRecords: number;
  decreasedRecords: number;
  /** A value, so it may arrive as a carrier. `null` when the aggregation is `COUNT`. */
  largestIncrease: number | LosslessNumber | null;
  /** Same axis, negative. `null` when the aggregation is `COUNT`. */
  largestDecrease: number | LosslessNumber | null;
  /** What `AVG` divided by. Not the denominator of the change counts, as above. */
  measuredRecords: number;
}

export interface SimulationErrorSample {
  recordIndex: number;
  errorClass: string;
  errorMessage: string;
  inputFactKeys: string[];
}

export interface PolicyImpact {
  policyVersionId: string;
  comparison: Comparison;
}

export interface Comparison {
  baselineVersionId: string;
  difference: ImpactDifference;
}

export interface ImpactDifference {
  matchedCountDelta: number;
  /** A ratio, handled like {@link MetricSummary}'s `deltaPercentage`. */
  matchedRateDelta: number | LosslessNumber;
  /** An exact decimal, with the same handling as {@link MetricSummary}'s values. */
  metricValueDelta: number | LosslessNumber;
}

/**
 * How many records the target and baseline versions decided differently, and for each action how
 * many records gained or lost it. `null` when no baseline version was compared; for the other
 * cases, see https://docs.lexq.io/guides/simulation#reading-decision-changes.
 */
export interface DecisionChanges {
  changedRecords: number;
  effects: EffectChangeCount[];
}

/**
 * An action that the target version added to or removed from `recordCount` records, compared with
 * the baseline version. Its parameters were written by a user, so print them with `safeJson`.
 */
export interface EffectChangeCount {
  action: ActionDefinition;
  direction: 'ADDED' | 'REMOVED';
  recordCount: number;
}

/**
 * The processed records in which a fact that only the baseline version reads is missing or has the
 * wrong type, and those facts. Each such record is still compared, so the comparison may be
 * inaccurate. `null` whenever `decisionChanges` is, and for a simulation that completed before LexQ
 * counted these records.
 */
export interface BaselineFactIssues {
  affectedRecords: number;
  factKeys: string[];
}

export interface RuleStat {
  ruleId: string;
  ruleName: string;
  matchedCount: number;
  /** An exact decimal, with the same handling as {@link MetricSummary}'s values. */
  metricValue: number | LosslessNumber;
}

// ══════════════════════════════════════════
// Dry Run Compare
// ══════════════════════════════════════════

export interface DryRunCompareRequest {
  facts: Record<string, unknown>;
  contexts?: Record<string, unknown>;
  versionIdA: string;
  versionIdB: string;
}

export interface DryRunCompareResponse {
  resultA: DryRunResponse;
  resultB: DryRunResponse;
  diff: OutputDiff;
}

export interface OutputDiff {
  mutatedDiff: Record<string, OutputValueChange>;
  generatedDiff: Record<string, OutputValueChange>;
}

export interface OutputValueChange {
  before: unknown;
  after: unknown;
}

export interface DatasetUploadResponse {
  path: string;
  filename: string;
  size: number;
  contentType: string;
}
