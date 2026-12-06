import { calculateBatchThermalState, getDrugProfile } from '../core/thermodynamics';
import { verifyLedgerChain } from '../core/ledger';
import type { BatchThermalState, LedgerDispositionRecord } from '../core/types';
import {
  type BatchBundle,
  getBatchBundleByCodeOrIssue,
  listAllDispositionsChronological,
} from '../db/repository';

export interface ReleaseGateEvaluation {
  found: boolean;
  allowed: boolean;
  batchCode: string;
  jiraIssueKey: string | null;
  sopCitation: string;
  reason: string;
  failedChecks: string[];
  thermalState: BatchThermalState | null;
  latestDisposition: LedgerDispositionRecord | null;
  ledgerIntegrityValid: boolean;
}

/**
 * Shared deterministic release gate evaluated across workflowValidator,
 * Jira issue-updated trigger guard, Rovo actions, MCP tools, and Custom UI.
 */
export function evaluateReleaseGateFromData(
  bundle: BatchBundle | null,
  batchCodeOrIssueKey: string,
  allDispositions: readonly LedgerDispositionRecord[],
): ReleaseGateEvaluation {
  if (!bundle) {
    return {
      found: false,
      allowed: true,
      batchCode: batchCodeOrIssueKey,
      jiraIssueKey: null,
      sopCitation: 'N/A',
      reason: `No cold-chain batch linked to "${batchCodeOrIssueKey}" — gate passed as non-cold-chain issue.`,
      failedChecks: [],
      thermalState: null,
      latestDisposition: null,
      ledgerIntegrityValid: true,
    };
  }

  const profile = getDrugProfile(bundle.batch.drugClass);
  const thermalState = calculateBatchThermalState(
    bundle.batch.batchCode,
    profile,
    bundle.legs,
    bundle.events,
  );
  const latestDisposition =
    bundle.dispositions[bundle.dispositions.length - 1] ?? null;

  const ledgerCheck = verifyLedgerChain(allDispositions);

  const failedChecks: string[] = [];

  if (thermalState.freezeDamaged) {
    failedChecks.push(
      `Freeze excursion (< ${profile.freezeDamageBelowC ?? 0}°C) caused irreversible protein/adjuvant damage`,
    );
  }
  if (thermalState.remainingBudgetPct <= 0) {
    failedChecks.push(
      `Cumulative thermal stability budget exhausted (${thermalState.remainingBudgetPct}% left)`,
    );
  }
  if (thermalState.cumulativeMktC > profile.sopMaxMktC) {
    failedChecks.push(
      `Cumulative USP <1079> MKT (${thermalState.cumulativeMktC}°C) exceeds ${profile.sopCode} ${profile.sopSection} ceiling (${profile.sopMaxMktC}°C)`,
    );
  }
  if (!ledgerCheck.valid) {
    failedChecks.push(`Audit ledger integrity verification failed (${ledgerCheck.reason ?? 'hash mismatch'})`);
  }
  if (!latestDisposition) {
    failedChecks.push(
      `Missing Qualified Person (QP) SHA-256 disposition sign-off (${profile.sopCode} Section 4.3)`,
    );
  } else if (
    latestDisposition.decision === 'DESTROY' ||
    latestDisposition.decision === 'QUARANTINE'
  ) {
    failedChecks.push(
      `Batch disposition is ${latestDisposition.decision} (signed by ${latestDisposition.qpDisplayName}) — release prohibited`,
    );
  }

  const allowed = failedChecks.length === 0;
  const sopCitation = `${profile.sopCode} ${profile.sopSection}`;
  const reason = allowed
    ? `RELEASE AUTHORIZED: Batch ${bundle.batch.batchCode} passes ${sopCitation} (MKT ${thermalState.cumulativeMktC}°C <= ${profile.sopMaxMktC}°C, ${thermalState.remainingBudgetPct}% budget left, QP signed by ${latestDisposition?.qpDisplayName ?? 'QP'}).`
    : `RELEASE BLOCKED BY SHELFLIFE: Batch ${bundle.batch.batchCode} failed ${sopCitation} — ${failedChecks.join(' | ')}.`;

  return {
    found: true,
    allowed,
    batchCode: bundle.batch.batchCode,
    jiraIssueKey: bundle.batch.jiraIssueKey,
    sopCitation,
    reason,
    failedChecks,
    thermalState,
    latestDisposition,
    ledgerIntegrityValid: ledgerCheck.valid,
  };
}

export async function evaluateReleaseGate(
  batchCodeOrIssueKey: string,
): Promise<ReleaseGateEvaluation> {
  const [bundle, allDispositions] = await Promise.all([
    getBatchBundleByCodeOrIssue(batchCodeOrIssueKey),
    listAllDispositionsChronological(),
  ]);
  return evaluateReleaseGateFromData(bundle, batchCodeOrIssueKey, allDispositions);
}
