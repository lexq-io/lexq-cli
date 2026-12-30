import type {
  DeployGateCheck,
  DeploymentScheduleStatus,
  DeploymentType,
  PolicyGroupStatus,
  PolicyVersionStatus,
  ScheduleCancelReason,
  ScheduleFailureReason,
} from './enums';

// ══════════════════════════════════════════
// Response — Summary
// ══════════════════════════════════════════

export interface DeploymentSummary {
  id: string;
  policyGroupId: string;
  policyGroupName: string;
  /** When the group was deleted, or `null` if it has not been. */
  policyGroupArchivedAt: string | null;
  versionId: string;
  versionNo: number | null;
  previousVersionId: string | null;
  deployedBy: string;
  deployedByName: string;
  memo: string | null;
  snapshotHash: string;
  deploymentType: DeploymentType;
  deployedAt: string;
}

// ══════════════════════════════════════════
// Response — Detail
// ══════════════════════════════════════════

export interface DeploymentDetail {
  id: string;
  policyGroupId: string;
  policyGroupName: string;
  /** When the group was deleted, or `null` if it has not been. */
  policyGroupArchivedAt: string | null;
  versionId: string;
  versionNo: number;
  previousVersionId: string | null;
  deploymentType: DeploymentType;
  memo: string | null;
  deployedAt: string;

  // Who deployed it
  deployedBy: string;
  deployedByName: string;

  // Snapshot integrity
  snapshotHash: string;
  hashValid: boolean;

  // Current status of that version (it may since have been deleted)
  currentVersionStatus: PolicyVersionStatus | null;

  // The version this replaced (null on a first deployment)
  previousVersionNo: number | null;
  previousVersionStatus: PolicyVersionStatus | null;
}

// ══════════════════════════════════════════
// Response — Deployment Status (Overview)
// ══════════════════════════════════════════

export interface DeploymentStatus {
  groupId: string;
  groupName: string;
  priority: number;
  groupStatus: PolicyGroupStatus;

  currentVersionId: string | null;
  currentVersionName: string | null;
  currentVersionEffectiveTo: string | null;

  currentDeploymentId: string | null;
  previousVersionId: string | null;
  previousVersionName: string | null;
  canRollback: boolean;

  lastDeploymentType: DeploymentType | null;
  lastDeployedBy: string | null;
  lastDeployedByName: string | null;
  lastDeployedAt: string | null;
}

// ══════════════════════════════════════════
// Response — Deploy Gate
// ══════════════════════════════════════════

export interface DeployGateStatus {
  /** Whether the organization has turned the gate on. When `false`, `missing` blocks nothing. */
  enabled: boolean;
  /** The hash of the version's rules, or `null` when they cannot be published as they are. */
  snapshotHash: string | null;
  missing: DeployGateCheck[];
  /** When `VERIFICATION` is missing, the completed verification to resolve, if any, else `null`. */
  unresolvedVerificationId: string | null;
}

// ══════════════════════════════════════════
// Request
// ══════════════════════════════════════════

export interface PublishRequest {
  memo: string;
}

export interface DeployRequest {
  versionId: string;
  memo: string;
}

export interface RollbackRequest {
  memo: string;
  expectedCurrentVersionId?: string;
  expectedCurrentDeploymentId?: string;
}

export interface UndeployRequest {
  memo: string;
}

// ══════════════════════════════════════════
// Response — Scheduled Deployment
// ══════════════════════════════════════════

export interface DeploymentSchedule {
  id: string;
  policyGroupId: string;
  policyGroupName: string | null;
  /** When the group was deleted, or `null` if it has not been. */
  policyGroupArchivedAt: string | null;
  versionId: string;
  versionNo: number | null;
  scheduledFor: string;
  scheduledBy: string;
  scheduledByName: string;
  memo: string | null;
  status: DeploymentScheduleStatus;
  executedAt: string | null;
  executedDeploymentId: string | null;
  canceledAt: string | null;
  canceledByName: string | null;
  canceledReason: ScheduleCancelReason | null;
  failedReason: ScheduleFailureReason | null;
  /** Why a FAILED schedule was not deployed. `null` in every other status. */
  failureDetail: string | null;
  /** What the version lacked when the deploy gate stopped the deployment. Otherwise `null`. */
  missingGateChecks: DeployGateCheck[] | null;
  createdAt: string;
}

// ══════════════════════════════════════════
// Request — Scheduled Deployment
// ══════════════════════════════════════════

export interface ScheduleRequest {
  versionId: string;
  memo: string;
}
