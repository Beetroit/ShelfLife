import { rankRescueOptions } from '../core/rescue-optimizer';
import {
  calculateBatchThermalState,
  getDrugProfile,
  simulateDelayImpact,
} from '../core/thermodynamics';
import type { DispositionDecision } from '../core/types';
import {
  getBatchBundleByCodeOrIssue,
  listAllBatchBundles,
  listColdDepots,
} from '../db/repository';
import { recordSignedDisposition } from '../services/disposition-service';
import { evaluateReleaseGate } from '../services/release-gate';
import { getConnectedStakeholders } from '../services/teamwork-graph';

interface RovoActionPayload {
  batchCode?: string;
  delayHours?: number;
  tempC?: number;
  decision?: string;
  rationale?: string;
  context?: {
    accountId?: string;
    jira?: {
      issueKey?: string;
    };
  };
}

function resolveBatchTarget(payload: RovoActionPayload): string {
  const candidate = payload.batchCode?.trim() || payload.context?.jira?.issueKey?.trim();
  if (!candidate) {
    throw new Error('batchCode (e.g. VX-904) or Jira issue context is required.');
  }
  return candidate;
}

export async function handleGetBatchThermalState(
  payload: RovoActionPayload,
): Promise<Record<string, unknown>> {
  const target = resolveBatchTarget(payload);
  const bundle = await getBatchBundleByCodeOrIssue(target);
  if (!bundle) {
    return {
      ok: false,
      error: `Batch or issue "${target}" not found. Run "Launch Demo Crisis World" in ShelfLife Command Tower first.`,
    };
  }

  const profile = getDrugProfile(bundle.batch.drugClass);
  const thermalState = calculateBatchThermalState(
    bundle.batch.batchCode,
    profile,
    bundle.legs,
    bundle.events,
  );

  return {
    ok: true,
    batchCode: bundle.batch.batchCode,
    productName: bundle.batch.productName,
    doses: bundle.batch.doses,
    valueUsd: bundle.batch.valueUsd,
    route: `${bundle.batch.originHub} -> ${bundle.batch.destHub}`,
    jiraIssueKey: bundle.batch.jiraIssueKey,
    sopCitation: `${profile.sopCode} ${profile.sopSection}`,
    sopRuleText: profile.sopRuleText,
    thermalState,
  };
}

export async function handleSimulateDelayImpact(
  payload: RovoActionPayload,
): Promise<Record<string, unknown>> {
  const delayHours = Number(payload.delayHours ?? 0);
  if (!Number.isFinite(delayHours) || delayHours < 0) {
    return { ok: false, error: 'delayHours must be a non-negative number.' };
  }

  const rawCode = payload.batchCode?.trim() ?? '';
  if (rawCode.toUpperCase() === 'ALL') {
    const bundles = await listAllBatchBundles();
    const simulations = bundles.map(({ batch, legs, events }) => {
      const profile = getDrugProfile(batch.drugClass);
      const before = calculateBatchThermalState(batch.batchCode, profile, legs, events);
      const after = simulateDelayImpact(
        batch.batchCode,
        profile,
        legs,
        events,
        delayHours,
        payload.tempC,
      );
      return {
        batchCode: batch.batchCode,
        productName: batch.productName,
        doses: batch.doses,
        valueUsd: batch.valueUsd,
        remainingBeforePct: before.remainingBudgetPct,
        remainingAfterPct: after.remainingBudgetPct,
        mktAfterC: after.cumulativeMktC,
        sopMaxMktC: after.sopMaxMktC,
        breachesDuringDelay: !before.cumulativeBreached && after.cumulativeBreached,
        riskAfter: after.riskLevel,
      };
    });

    simulations.sort((a, b) => a.remainingAfterPct - b.remainingAfterPct);
    return {
      ok: true,
      delayHours,
      assumedTempC: payload.tempC ?? 'current batch sensor temperature',
      simulations,
    };
  }

  const target = resolveBatchTarget(payload);
  const bundle = await getBatchBundleByCodeOrIssue(target);
  if (!bundle) {
    return { ok: false, error: `Batch "${target}" not found.` };
  }
  const profile = getDrugProfile(bundle.batch.drugClass);
  const before = calculateBatchThermalState(
    bundle.batch.batchCode,
    profile,
    bundle.legs,
    bundle.events,
  );
  const after = simulateDelayImpact(
    bundle.batch.batchCode,
    profile,
    bundle.legs,
    bundle.events,
    delayHours,
    payload.tempC,
  );

  return {
    ok: true,
    batchCode: bundle.batch.batchCode,
    delayHours,
    before,
    after,
    newlyBreached: !before.cumulativeBreached && after.cumulativeBreached,
  };
}

export async function handleGetSopAndStakeholders(
  payload: RovoActionPayload,
): Promise<Record<string, unknown>> {
  const target = resolveBatchTarget(payload);
  const bundle = await getBatchBundleByCodeOrIssue(target);
  if (!bundle) {
    return { ok: false, error: `Batch "${target}" not found.` };
  }

  const stakeholders = await getConnectedStakeholders({
    sopPageId: bundle.batch.sopPageId,
    jiraIssueKey: bundle.batch.jiraIssueKey,
    drugClass: bundle.batch.drugClass,
    useAsUser: Boolean(payload.context?.accountId),
  });

  return {
    ok: true,
    batchCode: bundle.batch.batchCode,
    jiraIssueKey: bundle.batch.jiraIssueKey,
    sopPageId: bundle.batch.sopPageId,
    ...stakeholders,
  };
}

export async function handleRankRescueOptions(
  payload: RovoActionPayload,
): Promise<Record<string, unknown>> {
  const target = resolveBatchTarget(payload);
  const [bundle, depots] = await Promise.all([
    getBatchBundleByCodeOrIssue(target),
    listColdDepots(),
  ]);
  if (!bundle) {
    return { ok: false, error: `Batch "${target}" not found.` };
  }

  const profile = getDrugProfile(bundle.batch.drugClass);
  const thermalState = calculateBatchThermalState(
    bundle.batch.batchCode,
    profile,
    bundle.legs,
    bundle.events,
  );

  const rankedOptions = rankRescueOptions({
    batchCode: bundle.batch.batchCode,
    doses: bundle.batch.doses,
    valueUsd: bundle.batch.valueUsd,
    thermalState,
    depots,
  });

  return {
    ok: true,
    batchCode: bundle.batch.batchCode,
    doses: bundle.batch.doses,
    valueUsd: bundle.batch.valueUsd,
    thermalState,
    rankedOptions,
  };
}

export async function handleCheckReleaseGate(
  payload: RovoActionPayload,
): Promise<Record<string, unknown>> {
  const target = resolveBatchTarget(payload);
  const evaluation = await evaluateReleaseGate(target);
  return {
    ok: true,
    ...evaluation,
  };
}

export async function handleRecordQpDisposition(
  payload: RovoActionPayload,
): Promise<Record<string, unknown>> {
  const target = resolveBatchTarget(payload);
  const normalizedDecision = (payload.decision ?? '').trim().toUpperCase();
  if (
    normalizedDecision !== 'REROUTE' &&
    normalizedDecision !== 'QUARANTINE' &&
    normalizedDecision !== 'DESTROY'
  ) {
    return {
      ok: false,
      error: 'decision must be one of: REROUTE, QUARANTINE, DESTROY.',
    };
  }

  const rationale = payload.rationale?.trim();
  if (!rationale) {
    return { ok: false, error: 'rationale is required for GMP/GDP audit trail.' };
  }

  const qpAccountId = payload.context?.accountId?.trim() || 'system-qp';
  const result = await recordSignedDisposition({
    batchCodeOrIssueKey: target,
    decision: normalizedDecision as DispositionDecision,
    rationale,
    qpAccountId,
  });

  return { ...result };
}
