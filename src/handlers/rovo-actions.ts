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
import {
  AuthorizationError,
  assertIssueAccess,
  assertQpAuthorized,
} from '../services/authz';
import { recordSignedDisposition } from '../services/disposition-service';
import { evaluateReleaseGate } from '../services/release-gate';
import { getConnectedStakeholders } from '../services/teamwork-graph';

interface RovoRuntimeContext {
  accountId?: string;
  jira?: {
    issueKey?: string;
  };
}

interface RovoActionPayload {
  batchCode?: string;
  delayHours?: number;
  tempC?: number;
  decision?: string;
  rationale?: string;
  context?: RovoRuntimeContext;
}

function resolveBatchTarget(
  payload: RovoActionPayload,
  runtimeContext?: RovoRuntimeContext,
): string | null {
  return (
    payload.batchCode?.trim() ||
    runtimeContext?.jira?.issueKey?.trim() ||
    payload.context?.jira?.issueKey?.trim() ||
    null
  );
}

async function authorizeBatchRead(issueKey: string | null): Promise<string | null> {
  if (!issueKey) return null;
  try {
    await assertIssueAccess(issueKey, 'BROWSE_PROJECTS');
    return null;
  } catch (err: unknown) {
    if (err instanceof AuthorizationError) {
      return err.message;
    }
    throw err;
  }
}

export async function handleGetBatchThermalState(
  payload: RovoActionPayload,
  runtimeContext?: RovoRuntimeContext,
): Promise<Record<string, unknown>> {
  const target = resolveBatchTarget(payload, runtimeContext);
  if (!target) {
    return { ok: false, error: 'batchCode (e.g. VX-904) or Jira issue context is required.' };
  }
  const bundle = await getBatchBundleByCodeOrIssue(target);
  if (!bundle) {
    return {
      ok: false,
      error: `Batch or issue "${target}" not found. Run "Launch Demo Crisis World" in ShelfLife Command Tower first.`,
    };
  }
  const authError = await authorizeBatchRead(bundle.batch.jiraIssueKey);
  if (authError) return { ok: false, error: authError };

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
  runtimeContext?: RovoRuntimeContext,
): Promise<Record<string, unknown>> {
  const delayHours = Number(payload.delayHours ?? 0);
  if (!Number.isFinite(delayHours) || delayHours < 0 || delayHours > 720) {
    return { ok: false, error: 'delayHours must be between 0 and 720.' };
  }
  if (payload.tempC !== undefined && (!Number.isFinite(payload.tempC) || payload.tempC < -100 || payload.tempC > 85)) {
    return { ok: false, error: 'tempC must be between -100 and 85.' };
  }

  const rawCode = payload.batchCode?.trim() ?? '';
  if (rawCode.toUpperCase() === 'ALL') {
    const bundles = await listAllBatchBundles();
    const uniqueIssueKeys = Array.from(
      new Set(bundles.map((b) => b.batch.jiraIssueKey).filter((k): k is string => Boolean(k))),
    );
    const accessEntries = await Promise.all(
      uniqueIssueKeys.map(async (key) => {
        try {
          await assertIssueAccess(key, 'BROWSE_PROJECTS');
          return [key, true] as const;
        } catch {
          return [key, false] as const;
        }
      }),
    );
    const allowedIssueSet = new Set(accessEntries.filter(([, ok]) => ok).map(([key]) => key));
    const accessibleBundles = bundles.filter(
      (b) => !b.batch.jiraIssueKey || allowedIssueSet.has(b.batch.jiraIssueKey),
    );
    const simulations = accessibleBundles.map(({ batch, legs, events }) => {
      const profile = getDrugProfile(batch.drugClass);
      const before = calculateBatchThermalState(batch.batchCode, profile, legs, events);
      const after = simulateDelayImpact(
        batch.batchCode,
        profile,
        legs,
        events,
        delayHours,
        payload.tempC,
        before,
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

  const target = resolveBatchTarget(payload, runtimeContext);
  if (!target) {
    return { ok: false, error: 'batchCode (e.g. VX-904) or Jira issue context is required.' };
  }
  const bundle = await getBatchBundleByCodeOrIssue(target);
  if (!bundle) {
    return { ok: false, error: `Batch "${target}" not found.` };
  }
  const authError = await authorizeBatchRead(bundle.batch.jiraIssueKey);
  if (authError) return { ok: false, error: authError };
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
    before,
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
  runtimeContext?: RovoRuntimeContext,
): Promise<Record<string, unknown>> {
  const target = resolveBatchTarget(payload, runtimeContext);
  if (!target) {
    return { ok: false, error: 'batchCode (e.g. VX-904) or Jira issue context is required.' };
  }
  const bundle = await getBatchBundleByCodeOrIssue(target);
  if (!bundle) {
    return { ok: false, error: `Batch "${target}" not found.` };
  }
  const authError = await authorizeBatchRead(bundle.batch.jiraIssueKey);
  if (authError) return { ok: false, error: authError };

  const callerAccountId = runtimeContext?.accountId ?? payload.context?.accountId;
  const stakeholders = await getConnectedStakeholders({
    sopPageId: bundle.batch.sopPageId,
    jiraIssueKey: bundle.batch.jiraIssueKey,
    drugClass: bundle.batch.drugClass,
    useAsUser: Boolean(callerAccountId),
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
  runtimeContext?: RovoRuntimeContext,
): Promise<Record<string, unknown>> {
  const target = resolveBatchTarget(payload, runtimeContext);
  if (!target) {
    return { ok: false, error: 'batchCode (e.g. VX-904) or Jira issue context is required.' };
  }
  const [bundle, depots] = await Promise.all([
    getBatchBundleByCodeOrIssue(target),
    listColdDepots(),
  ]);
  if (!bundle) {
    return { ok: false, error: `Batch "${target}" not found.` };
  }
  const authError = await authorizeBatchRead(bundle.batch.jiraIssueKey);
  if (authError) return { ok: false, error: authError };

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
  runtimeContext?: RovoRuntimeContext,
): Promise<Record<string, unknown>> {
  const target = resolveBatchTarget(payload, runtimeContext);
  if (!target) {
    return { ok: false, error: 'batchCode (e.g. VX-904) or Jira issue context is required.' };
  }
  const evaluation = await evaluateReleaseGate(target);
  const authError = await authorizeBatchRead(evaluation.jiraIssueKey);
  if (authError) return { ok: false, error: authError };
  return {
    ok: true,
    ...evaluation,
  };
}

export async function handleRecordQpDisposition(
  payload: RovoActionPayload,
  runtimeContext?: RovoRuntimeContext,
): Promise<Record<string, unknown>> {
  const target = resolveBatchTarget(payload, runtimeContext);
  if (!target) {
    return { ok: false, error: 'batchCode (e.g. VX-904) or Jira issue context is required.' };
  }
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
  if (!rationale || rationale.length > 2000) {
    return { ok: false, error: 'rationale (1-2000 chars) is required for GMP/GDP audit trail.' };
  }

  const bundle = await getBatchBundleByCodeOrIssue(target);
  if (!bundle) {
    return { ok: false, error: `Batch "${target}" not found.` };
  }

  try {
    // Never trust payload.context.accountId alone; verify against runtime context and Jira api.asUser()
    const qp = await assertQpAuthorized(
      runtimeContext?.accountId?.trim(),
      bundle.batch.jiraIssueKey,
    );
    const result = await recordSignedDisposition({
      batchCodeOrIssueKey: bundle.batch.batchCode,
      decision: normalizedDecision as DispositionDecision,
      rationale,
      qpAccountId: qp.accountId,
      qpDisplayName: qp.displayName,
    });
    return { ...result };
  } catch (err: unknown) {
    if (err instanceof AuthorizationError) {
      return { ok: false, error: err.message };
    }
    throw err;
  }
}
