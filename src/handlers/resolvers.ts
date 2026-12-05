import { webTrigger } from '@forge/api';
import Resolver from '@forge/resolver';
import { verifyLedgerChain } from '../core/ledger';
import { rankRescueOptions } from '../core/rescue-optimizer';
import { calculateBatchThermalState, getDrugProfile } from '../core/thermodynamics';
import type { DispositionDecision } from '../core/types';
import {
  getBatchBundleByCodeOrIssue,
  getSetting,
  listAllBatchBundles,
  listAllDispositionsChronological,
  listBatchesBySopPageId,
  listColdDepots,
} from '../db/repository';
import { seedDemoCrisisWorld } from '../services/demo-seeder';
import { recordSignedDisposition } from '../services/disposition-service';
import { evaluateReleaseGate } from '../services/release-gate';
import {
  getConnectedStakeholders,
  syncBatchesAndDepotsToTwg,
} from '../services/teamwork-graph';
import { ingestTelemetryEvent } from './webtrigger';

const uiResolver = new Resolver();

interface ResolverContext {
  accountId?: string;
  extension?: {
    issue?: { key?: string };
    content?: { id?: string };
  };
}

async function getSafeWebtriggerUrl(): Promise<string | null> {
  try {
    return await webTrigger.getUrl('shelflife-telemetry-webtrigger');
  } catch {
    return null;
  }
}

async function buildDashboardPayload() {
  const [bundles, depots, allDispositions, webtriggerUrl, sopPageId, sopPageTitle, siteBaseUrl] =
    await Promise.all([
      listAllBatchBundles(),
      listColdDepots(),
      listAllDispositionsChronological(),
      getSafeWebtriggerUrl(),
      getSetting('sop_page_id'),
      getSetting('sop_page_title'),
      getSetting('site_base_url'),
    ]);

  const ledgerVerification = verifyLedgerChain(allDispositions);

  const enrichedBatches = bundles.map(({ batch, legs, events, dispositions }) => {
    const profile = getDrugProfile(batch.drugClass);
    const thermalState = calculateBatchThermalState(batch.batchCode, profile, legs, events);
    const rescueOptions = rankRescueOptions({
      batchCode: batch.batchCode,
      doses: batch.doses,
      valueUsd: batch.valueUsd,
      thermalState,
      depots,
    });
    return {
      batch,
      thermalState,
      rescueOptions,
      dispositions,
      sopCitation: `${profile.sopCode} ${profile.sopSection}`,
    };
  });

  const totalBatches = enrichedBatches.length;
  const breachedBatches = enrichedBatches.filter((b) => b.thermalState.cumulativeBreached);
  const activeExcursions = enrichedBatches.filter(
    (b) => b.thermalState.riskLevel === 'CRITICAL' || b.thermalState.riskLevel === 'BREACHED',
  ).length;
  const protectedBatches = enrichedBatches.filter((b) => !b.thermalState.cumulativeBreached);
  const totalDosesProtected = protectedBatches.reduce((sum, b) => sum + b.batch.doses, 0);
  const totalValueProtectedUsd = protectedBatches.reduce((sum, b) => sum + b.batch.valueUsd, 0);

  return {
    ok: true,
    kpis: {
      totalBatches,
      activeExcursions,
      breachedCount: breachedBatches.length,
      totalDosesProtected,
      totalValueProtectedUsd,
      ledgerValid: ledgerVerification.valid,
      ledgerCount: ledgerVerification.checkedCount,
    },
    batches: enrichedBatches,
    depots,
    dispositions: allDispositions,
    ledgerVerification,
    webtriggerUrl,
    sopPageId,
    sopPageTitle,
    siteBaseUrl,
  };
}

uiResolver.define('healthCheck', async () => {
  return { ok: true, service: 'shelflife' };
});

uiResolver.define('getDashboardState', async () => {
  return buildDashboardPayload();
});

uiResolver.define('launchDemoCrisisWorld', async () => {
  const seedResult = await seedDemoCrisisWorld(async (batches, depots, siteBaseUrl) => {
    return syncBatchesAndDepotsToTwg(
      batches.map((b) => {
        const profile = getDrugProfile(b.drugClass);
        return {
          batch: b,
          riskLabel: b.status,
          summaryText: `Batch ${b.batchCode} (${b.productName}) ${b.originHub}->${b.destHub}, ${b.doses} doses ($${b.valueUsd}), ${profile.sopCode} ${profile.sopSection}.`,
        };
      }),
      depots,
      siteBaseUrl,
    );
  });

  const dashboard = await buildDashboardPayload();
  return {
    ...dashboard,
    seedResult,
  };
});

uiResolver.define('injectCrisisSpike', async (req) => {
  const payload = (req.payload ?? {}) as {
    batchCode?: string;
    tempC?: number;
    durationMins?: number;
    location?: string;
  };
  const ingestion = await ingestTelemetryEvent({
    batchCode: payload.batchCode ?? 'VX-904',
    sensorId: 'REEFER-R42',
    tempC: typeof payload.tempC === 'number' ? payload.tempC : 11.4,
    ambientC: 38.0,
    durationMins: typeof payload.durationMins === 'number' ? payload.durationMins : 35,
    location: payload.location ?? 'Lagos Airport Tarmac (Compressor Fault)',
    source: 'COMMAND_TOWER_SIM',
  });
  const dashboard = await buildDashboardPayload();
  return {
    ...dashboard,
    ingestion,
  };
});

uiResolver.define('verifyAuditChain', async () => {
  const dispositions = await listAllDispositionsChronological();
  return {
    ok: true,
    verification: verifyLedgerChain(dispositions),
    dispositions,
  };
});

uiResolver.define('getIssuePanelState', async (req) => {
  const ctx = (req.context ?? {}) as ResolverContext;
  const payload = (req.payload ?? {}) as { batchCode?: string };
  const target =
    payload.batchCode?.trim() || ctx.extension?.issue?.key?.trim() || 'VX-904';

  const bundle = await getBatchBundleByCodeOrIssue(target);
  if (!bundle) {
    return {
      ok: true,
      linked: false,
      target,
      message: 'No cold-chain batch is linked to this Jira issue yet. Launch Demo Crisis World from ShelfLife Command Tower.',
    };
  }

  const profile = getDrugProfile(bundle.batch.drugClass);
  const thermalState = calculateBatchThermalState(
    bundle.batch.batchCode,
    profile,
    bundle.legs,
    bundle.events,
  );
  const [depots, releaseGate, stakeholders, allDispositions] = await Promise.all([
    listColdDepots(),
    evaluateReleaseGate(bundle.batch.batchCode),
    getConnectedStakeholders({
      sopPageId: bundle.batch.sopPageId,
      jiraIssueKey: bundle.batch.jiraIssueKey,
      drugClass: bundle.batch.drugClass,
      useAsUser: Boolean(ctx.accountId),
    }),
    listAllDispositionsChronological(),
  ]);

  const rescueOptions = rankRescueOptions({
    batchCode: bundle.batch.batchCode,
    doses: bundle.batch.doses,
    valueUsd: bundle.batch.valueUsd,
    thermalState,
    depots,
  });

  return {
    ok: true,
    linked: true,
    batch: bundle.batch,
    profile,
    thermalState,
    rescueOptions,
    releaseGate,
    stakeholders,
    dispositions: bundle.dispositions,
    ledgerVerification: verifyLedgerChain(allDispositions),
  };
});

uiResolver.define('testReleaseGate', async (req) => {
  const ctx = (req.context ?? {}) as ResolverContext;
  const payload = (req.payload ?? {}) as { batchCode?: string };
  const target = payload.batchCode?.trim() || ctx.extension?.issue?.key?.trim() || 'VX-904';
  const evaluation = await evaluateReleaseGate(target);
  return { ok: true, evaluation };
});

uiResolver.define('signDisposition', async (req) => {
  const ctx = (req.context ?? {}) as ResolverContext;
  const payload = (req.payload ?? {}) as {
    batchCode?: string;
    decision?: string;
    rationale?: string;
  };
  const target = payload.batchCode?.trim() || ctx.extension?.issue?.key?.trim();
  if (!target) {
    return { ok: false, error: 'Missing batchCode or Jira issue context.' };
  }
  const decision = (payload.decision ?? '').toUpperCase();
  if (decision !== 'REROUTE' && decision !== 'QUARANTINE' && decision !== 'DESTROY') {
    return { ok: false, error: 'Invalid disposition decision.' };
  }
  const result = await recordSignedDisposition({
    batchCodeOrIssueKey: target,
    decision: decision as DispositionDecision,
    rationale: payload.rationale?.trim() || `Authorized ${decision} via Thermal Heartbeat Panel`,
    qpAccountId: ctx.accountId ?? 'system-qp',
  });
  return result;
});

uiResolver.define('getConfluenceBylineState', async (req) => {
  const ctx = (req.context ?? {}) as ResolverContext;
  const pageId = ctx.extension?.content?.id?.trim();

  const allBundles = await listAllBatchBundles();
  const governedRecords = pageId ? await listBatchesBySopPageId(pageId) : [];
  const governedIds = new Set(governedRecords.map((r) => r.id));

  const relevantBundles =
    governedIds.size > 0
      ? allBundles.filter((b) => governedIds.has(b.batch.id))
      : allBundles;

  const batches = relevantBundles.map(({ batch, legs, events }) => {
    const profile = getDrugProfile(batch.drugClass);
    const thermalState = calculateBatchThermalState(batch.batchCode, profile, legs, events);
    return { batch, thermalState };
  });

  const totalDoses = batches.reduce((s, b) => s + b.batch.doses, 0);
  const totalValueUsd = batches.reduce((s, b) => s + b.batch.valueUsd, 0);

  return {
    ok: true,
    pageId: pageId ?? null,
    isDirectSopPage: governedIds.size > 0,
    totalBatches: batches.length,
    totalDoses,
    totalValueUsd,
    batches,
  };
});

export const resolver = uiResolver.getDefinitions();
