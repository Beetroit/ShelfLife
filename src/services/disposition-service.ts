import { randomUUID } from 'node:crypto';
import api, { route } from '@forge/api';
import { createDispositionHash, GENESIS_HASH } from '../core/ledger';
import { calculateBatchThermalState, getDrugProfile } from '../core/thermodynamics';
import type { DispositionDecision, LedgerDispositionRecord } from '../core/types';
import {
  getBatchBundleByCodeOrIssue,
  getLatestDispositionHash,
  insertDisposition,
  updateBatchStatusAndIssue,
} from '../db/repository';
import { addJiraComment } from './jira-confluence';
import { syncConfluenceSopProperty } from './sop-sync';
import { syncBundleToTwg } from './teamwork-graph';

export interface RecordDispositionInput {
  batchCodeOrIssueKey: string;
  decision: DispositionDecision;
  rationale: string;
  qpAccountId: string;
  qpDisplayName?: string;
}

export interface RecordDispositionResult {
  ok: boolean;
  batchCode: string;
  record: LedgerDispositionRecord;
  twgSynced: number;
}

async function resolveCallerDisplayName(accountId: string): Promise<string> {
  if (!accountId || accountId === 'system-qp') {
    return 'Authorized Qualified Person (QP)';
  }
  try {
    const res = await api.asApp().requestJira(route`/rest/api/3/user?accountId=${accountId}`);
    if (res.ok) {
      const json = (await res.json()) as { displayName?: string };
      if (json.displayName) return json.displayName;
    }
  } catch {
    // safe default below
  }
  return `QP (${accountId.slice(0, 12)})`;
}

/**
 * Records a SHA-256 hash-chained QP disposition in Forge SQL,
 * updates batch status, syncs Teamwork Graph, and posts a signed audit comment to Jira.
 */
export async function recordSignedDisposition(
  input: RecordDispositionInput,
): Promise<RecordDispositionResult> {
  const bundle = await getBatchBundleByCodeOrIssue(input.batchCodeOrIssueKey);
  if (!bundle) {
    throw new Error(`Batch "${input.batchCodeOrIssueKey}" not found.`);
  }

  const profile = getDrugProfile(bundle.batch.drugClass);
  const thermalState = calculateBatchThermalState(
    bundle.batch.batchCode,
    profile,
    bundle.legs,
    bundle.events,
  );

  const prevHash = (await getLatestDispositionHash()) ?? GENESIS_HASH;
  const timestampIso = new Date().toISOString();
  const sopPageId = bundle.batch.sopPageId ?? 'sop-local-104';
  const sopPageVersion = bundle.batch.sopPageVersion ?? 1;
  const sopCitation = `${profile.sopCode} ${profile.sopSection}`;
  const qpDisplayName =
    input.qpDisplayName?.trim() || (await resolveCallerDisplayName(input.qpAccountId));

  const recordHash = createDispositionHash({
    prevHash,
    batchId: bundle.batch.id,
    mktC: thermalState.cumulativeMktC,
    remainingBudgetPct: thermalState.remainingBudgetPct,
    decision: input.decision,
    qpAccountId: input.qpAccountId,
    sopPageId,
    sopPageVersion,
    timestampIso,
  });

  const record: LedgerDispositionRecord = {
    id: `disp-${randomUUID()}`,
    batchId: bundle.batch.id,
    decision: input.decision,
    mktC: thermalState.cumulativeMktC,
    remainingBudgetPct: thermalState.remainingBudgetPct,
    qpAccountId: input.qpAccountId,
    qpDisplayName,
    rationale: input.rationale.trim(),
    sopCitation,
    sopPageId,
    sopPageVersion,
    prevHash,
    recordHash,
    timestampIso,
  };

  await insertDisposition(record);

  const nextStatus =
    input.decision === 'DESTROY'
      ? 'DESTROYED'
      : input.decision === 'QUARANTINE'
        ? 'QUARANTINED'
        : 'REROUTE_AUTHORIZED';
  await updateBatchStatusAndIssue(bundle.batch.id, nextStatus);

  const summaryText = `Batch ${bundle.batch.batchCode} disposition ${input.decision} signed by ${qpDisplayName} (SHA-256 ${recordHash.slice(0, 12)}...). MKT ${thermalState.cumulativeMktC}°C, Budget ${thermalState.remainingBudgetPct}%.`;
  const twgSynced = await syncBundleToTwg(
    { ...bundle.batch, status: nextStatus },
    summaryText,
    nextStatus,
  );

  if (bundle.batch.jiraIssueKey) {
    await addJiraComment(bundle.batch.jiraIssueKey, [
      `🔐 QP CRYPTOGRAPHIC DISPOSITION RECORDED: ${input.decision} (${bundle.batch.batchCode})`,
      `Signed By: ${qpDisplayName} (${input.qpAccountId}) | Timestamp: ${timestampIso}`,
      `Thermal Snapshot: MKT ${thermalState.cumulativeMktC}°C | Budget Left: ${thermalState.remainingBudgetPct}% | Citation: ${sopCitation} v${sopPageVersion}`,
      `Rationale: ${record.rationale}`,
      `SHA-256 Ledger Hash: ${recordHash} (prev: ${prevHash.slice(0, 12)}...)`,
    ]);
  }

  await syncConfluenceSopProperty(bundle.batch.sopPageId);

  return {
    ok: true,
    batchCode: bundle.batch.batchCode,
    record,
    twgSynced,
  };
}
