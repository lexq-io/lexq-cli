import type { LosslessNumber } from '@/lib/lossless-json';
import type { ApiExecutionStatus, ApiExecutionType } from './enums';
import type { ExecutionTrace, DecisionTrace } from './analytics';

// ══════════════════════════════════════════
// Response — Summary
// ══════════════════════════════════════════

export interface ExecutionHistorySummary {
  id: string;
  traceId: string;
  policyGroupId: string;
  policyGroupName: string | null;
  /** When the group was deleted, or `null` if it has not been. */
  policyGroupArchivedAt: string | null;
  policyVersionId: string;
  policyVersionNo: number | null;
  executionType: ApiExecutionType;
  isMatched: boolean;
  status: ApiExecutionStatus;
  latencyMs: number;
  clientIp: string | null;
  errorCode: string | null;
  executedAt: string;
}

// ══════════════════════════════════════════
// Response — Detail
// ══════════════════════════════════════════

export interface ExecutionHistoryDetail extends ExecutionHistorySummary {
  idempotencyKey: string | null;
  requestFacts: Record<string, unknown>;
  requestContexts: Record<string, unknown> | null;
  requestFactsHash: string | null;
  resultTraces: ExecutionTrace[];
  decisionTraces: DecisionTrace[];
  createdAt: string;
}

// ══════════════════════════════════════════
// Response — Stats
// ══════════════════════════════════════════

export interface ExecutionStatsResponse {
  totalExecutions: number;
  successCount: number;
  noMatchCount: number;
  failureCount: number;
  /**
   * Floating-point values. Each is a `LosslessNumber` when the engine writes it in a form
   * JavaScript would not, such as `100.0`, so convert with `Number(x)` before arithmetic or
   * `toFixed()`.
   */
  successRate: number | LosslessNumber;
  avgLatencyMs: number | LosslessNumber;
}
