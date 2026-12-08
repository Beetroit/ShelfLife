import { randomUUID } from 'node:crypto';
import api, { route } from '@forge/api';
import { createDispositionHash, GENESIS_HASH } from '../core/ledger';
import { calculateBatchThermalState, getDrugProfile } from '../core/thermodynamics';
import type { DispositionDecision, LedgerDispositionRecord } from '../core/types';
import {
  getBatchBundleByCodeOrIssue,
  getLatestDispositionTip,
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
  if (!accountId) {
    throw new Error('Authenticated qpAccountId is required.');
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

function isDuplicatePrevHashError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /duplicate|uq_disp_prev_hash|uq_disp_chain_seq|ER_DUP_ENTRY|UNIQUE constraint/i.test(msg);
}

/**
 * Records a SHA-256 hash-chained QP disposition in Forge SQL,
 * updates batch status, syncs Teamwork Graph, and posts a signed audit comment to Jira.
 */
export async function recordSignedDisposition(
  input: RecordDispositionInput,
): Promise<RecordDispositionResult> {
  if (!input.qpAccountId || input.qpAccountId === 'system-qp') {
    throw new Error('Authenticated Qualified Person accountId is required.');
  }

  const cleanRationale = input.rationale.trim();
  if (!cleanRationale || cleanRationale.length > 2000) {
    throw new Error('Disposition rationale must be between 1 and 2000 characters.');
  }

  const [bundle, resolvedDisplayName] = await Promise.all([
    getBatchBundleByCodeOrIssue(input.batchCodeOrIssueKey),
    input.qpDisplayName?.trim()
      ? Promise.resolve(input.qpDisplayName.trim())
      : resolveCallerDisplayName(input.qpAccountId),
  ]);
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

  const sopPageId = bundle.batch.sopPageId ?? 'sop-local-104';
  const sopPageVersion = bundle.batch.sopPageVersion ?? 1;
  const sopCitation = `${profile.sopCode} ${profile.sopSection}`;
  const qpDisplayName = resolvedDisplayName;

  // Bounded optimistic retry loop guards prev_hash linkage against concurrent sign-offs
  let record: LedgerDispositionRecord | null = null;
  let prevHash = GENESIS_HASH;
  let recordHash = '';
  let timestampIso = '';

  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const tip = await getLatestDispositionTip();
    prevHash = tip?.recordHash ?? GENESIS_HASH;
    const chainSeq = tip?.nextChainSeq ?? 1;
    timestampIso = new Date().toISOString();
    recordHash = createDispositionHash({
      prevHash,
      batchId: bundle.batch.id,
      mktC: thermalState.cumulativeMktC,
      remainingBudgetPct: thermalState.remainingBudgetPct,
      decision: input.decision,
      qpAccountId: input.qpAccountId,
      qpDisplayName,
      rationale: cleanRationale,
      sopCitation,
      sopPageId,
      sopPageVersion,
      timestampIso,
    });

    const candidate: LedgerDispositionRecord = {
      id: `disp-${Date.now().toString(36)}-${randomUUID().slice(0, 12)}`,
      batchId: bundle.batch.id,
      decision: input.decision,
      mktC: thermalState.cumulativeMktC,
      remainingBudgetPct: thermalState.remainingBudgetPct,
      qpAccountId: input.qpAccountId,
      qpDisplayName,
      rationale: cleanRationale,
      sopCitation,
      sopPageId,
      sopPageVersion,
      prevHash,
      recordHash,
      timestampIso,
      chainSeq,
    };

    try {
      await insertDisposition(candidate);
      record = candidate;
      break;
    } catch (err: unknown) {
      if (attempt < maxAttempts && isDuplicatePrevHashError(err)) {
        continue;
      }
      throw err;
    }
  }

  if (!record) {
    throw new Error('Failed to append disposition to SHA-256 ledger after concurrent retries.');
  }

  const nextStatus =
    input.decision === 'DESTROY'
      ? 'DESTROYED'
      : input.decision === 'QUARANTINE'
        ? 'QUARANTINED'
        : 'REROUTE_AUTHORIZED';
  await updateBatchStatusAndIssue(bundle.batch.id, nextStatus);

  const summaryText = `Batch ${bundle.batch.batchCode} disposition ${input.decision} signed by ${qpDisplayName} (SHA-256 ${recordHash.slice(0, 12)}...). MKT ${thermalState.cumulativeMktC}°C, Budget ${thermalState.remainingBudgetPct}%.`;

  const [twgRes] = await Promise.allSettled([
    syncBundleToTwg(
      { ...bundle.batch, status: nextStatus },
      summaryText,
      nextStatus,
    ),
    bundle.batch.jiraIssueKey
      ? addJiraComment(bundle.batch.jiraIssueKey, [
          `🔐 QP CRYPTOGRAPHIC DISPOSITION RECORDED: ${input.decision} (${bundle.batch.batchCode})`,
          `Signed By: ${qpDisplayName} (${input.qpAccountId}) | Timestamp: ${timestampIso}`,
          `Thermal Snapshot: MKT ${thermalState.cumulativeMktC}°C | Budget Left: ${thermalState.remainingBudgetPct}% | Citation: ${sopCitation} v${sopPageVersion}`,
          `Rationale: ${record.rationale}`,
          `SHA-256 Ledger Hash: ${recordHash} (prev: ${prevHash.slice(0, 12)}...)`,
        ])
      : Promise.resolve(),
    syncConfluenceSopProperty(bundle.batch.sopPageId),
  ]);
  const twgSynced = twgRes.status === 'fulfilled' ? twgRes.value : 0;

  return {
    ok: true,
    batchCode: bundle.batch.batchCode,
    record,
    twgSynced,
  };
}
