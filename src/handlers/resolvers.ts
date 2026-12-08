import { webTrigger } from '@forge/api';
import Resolver from '@forge/resolver';
import { verifyLedgerChain } from '../core/ledger';
import { rankRescueOptions } from '../core/rescue-optimizer';
import { calculateBatchThermalState, getDrugProfile } from '../core/thermodynamics';
import type { DispositionDecision } from '../core/types';
import {
  getBatchBundleByCodeOrIssue,
  getSettings,
  listAllBatchBundles,
  listAllDispositionsChronological,
  listColdDepots,
  setSetting,
} from '../db/repository';
import {
  assertAdminAuthorized,
  assertIssueAccess,
  assertQpAuthorized,
  isCallerJiraAdmin,
} from '../services/authz';
import { seedDemoCrisisWorld } from '../services/demo-seeder';
import { recordSignedDisposition } from '../services/disposition-service';
import {
  createOrUpdateConfluenceCertificatePage,
  readConfluenceSopPage,
} from '../services/jira-confluence';
import { evaluateReleaseGate, evaluateReleaseGateFromData } from '../services/release-gate';
import {
  applySopCeilingOverrideToSnapshot,
  buildSopGovernanceSnapshot,
  readConfluenceSopProperty,
} from '../services/sop-sync';
import {
  getConnectedStakeholders,
  syncBatchesAndDepotsToTwg,
} from '../services/teamwork-graph';
import { registerA2aBridgeWithRemote } from './a2a-bridge';
import {
  ensureTelemetryIngestSecret,
  ingestTelemetryEvent,
  rotateTelemetryIngestSecret,
} from './webtrigger';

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

async function filterAccessibleBundles(
  bundles: Awaited<ReturnType<typeof listAllBatchBundles>>,
  isAdmin: boolean,
  hasUserContext: boolean,
) {
  if (isAdmin || !hasUserContext) {
    return bundles;
  }
  const uniqueKeys = Array.from(
    new Set(bundles.map((b) => b.batch.jiraIssueKey).filter((k): k is string => Boolean(k))),
  );
  if (uniqueKeys.length === 0) {
    return bundles;
  }
  const checks = await Promise.all(
    uniqueKeys.map(async (key) => {
      try {
        await assertIssueAccess(key, 'BROWSE_PROJECTS');
        return [key, true] as const;
      } catch {
        return [key, false] as const;
      }
    }),
  );
  const allowed = new Set(checks.filter(([, ok]) => ok).map(([k]) => k));
  return bundles.filter((b) => !b.batch.jiraIssueKey || allowed.has(b.batch.jiraIssueKey));
}

async function buildDashboardPayload(isAdmin: boolean, hasUserContext = true) {
  const [rawBundles, depots, webtriggerUrl, telemetrySecret, settings] = await Promise.all([
    listAllBatchBundles(),
    listColdDepots(),
    isAdmin ? getSafeWebtriggerUrl() : Promise.resolve(null),
    isAdmin ? ensureTelemetryIngestSecret() : Promise.resolve(null),
    getSettings([
      'sop_page_id',
      'sop_page_title',
      'site_base_url',
      'twg_connection_id',
      'qp_group_name',
      'qp_account_ids',
    ]),
  ]);
  const bundles = await filterAccessibleBundles(rawBundles, isAdmin, hasUserContext);
  const sopPageId = settings.sop_page_id;
  const sopPageTitle = settings.sop_page_title;
  const siteBaseUrl = settings.site_base_url;
  const allDispositions = await listAllDispositionsChronological();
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
    isAdmin,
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
    telemetrySecret,
    twgConnected: Boolean(settings.twg_connection_id?.trim()),
    qpGroupName: settings.qp_group_name?.trim() || 'shelflife-qp',
    qpAccountIds: settings.qp_account_ids?.trim() || '',
    sopPageId,
    sopPageTitle,
    siteBaseUrl,
  };
}

uiResolver.define('healthCheck', async () => {
  return { ok: true, service: 'shelflife' };
});

uiResolver.define('getDashboardState', async (req) => {
  const ctx = (req.context ?? {}) as ResolverContext;
  const isAdmin = await isCallerJiraAdmin();
  return buildDashboardPayload(isAdmin, Boolean(ctx.accountId));
});

uiResolver.define('rotateTelemetrySecret', async (req) => {
  const ctx = (req.context ?? {}) as ResolverContext;
  await assertAdminAuthorized(ctx.accountId);
  const telemetrySecret = await rotateTelemetryIngestSecret();
  return { ok: true, telemetrySecret };
});

uiResolver.define('launchDemoCrisisWorld', async (req) => {
  const ctx = (req.context ?? {}) as ResolverContext;
  const admin = await assertAdminAuthorized(ctx.accountId);
  const [seedResult] = await Promise.all([
    seedDemoCrisisWorld(
      async (batches, depots, siteBaseUrl) => {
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
      },
      admin.accountId,
    ),
    ensureTelemetryIngestSecret(),
    registerA2aBridgeWithRemote(),
  ]);

  const dashboard = await buildDashboardPayload(true, Boolean(ctx.accountId));
  return {
    ...dashboard,
    seedResult,
  };
});

uiResolver.define('updateQpConfig', async (req) => {
  const ctx = (req.context ?? {}) as ResolverContext;
  await assertAdminAuthorized(ctx.accountId);
  const payload = (req.payload ?? {}) as {
    qpGroupName?: string;
    qpAccountIds?: string;
  };
  if (typeof payload.qpGroupName === 'string') {
    await setSetting('qp_group_name', payload.qpGroupName.trim().slice(0, 128));
  }
  if (typeof payload.qpAccountIds === 'string') {
    await setSetting('qp_account_ids', payload.qpAccountIds.trim().slice(0, 2000));
  }
  return { ok: true };
});

uiResolver.define('injectCrisisSpike', async (req) => {
  const payload = (req.payload ?? {}) as {
    batchCode?: string;
    tempC?: number;
    durationMins?: number;
    location?: string;
  };
  const batchCode = (payload.batchCode ?? 'VX-904').trim();
  const targetBundle = await getBatchBundleByCodeOrIssue(batchCode);
  await assertIssueAccess(targetBundle?.batch.jiraIssueKey, 'EDIT_ISSUES');

  const ingestion = await ingestTelemetryEvent({
    batchCode,
    sensorId: 'REEFER-R42',
    tempC: typeof payload.tempC === 'number' ? payload.tempC : 11.4,
    ambientC: 38.0,
    durationMins: typeof payload.durationMins === 'number' ? payload.durationMins : 35,
    location: payload.location ?? 'Lagos Airport Tarmac (Compressor Fault)',
    source: 'COMMAND_TOWER_SIM',
  });
  const isAdmin = await isCallerJiraAdmin();
  const dashboard = await buildDashboardPayload(isAdmin);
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
  const contextIssueKey = ctx.extension?.issue?.key?.trim();
  const target = payload.batchCode?.trim() || contextIssueKey || 'VX-904';

  const bundle = await getBatchBundleByCodeOrIssue(target);
  if (!bundle) {
    return {
      ok: true,
      linked: false,
      target,
      message: 'No cold-chain batch is linked to this Jira issue yet. Launch Demo Crisis World from ShelfLife Command Tower.',
    };
  }
  if (bundle.batch.jiraIssueKey && bundle.batch.jiraIssueKey !== contextIssueKey) {
    await assertIssueAccess(bundle.batch.jiraIssueKey, 'BROWSE_PROJECTS');
  }

  const profile = getDrugProfile(bundle.batch.drugClass);
  const thermalState = calculateBatchThermalState(
    bundle.batch.batchCode,
    profile,
    bundle.legs,
    bundle.events,
  );
  const [depots, stakeholders, allDispositions] = await Promise.all([
    listColdDepots(),
    getConnectedStakeholders({
      sopPageId: bundle.batch.sopPageId,
      jiraIssueKey: bundle.batch.jiraIssueKey,
      drugClass: bundle.batch.drugClass,
      useAsUser: Boolean(ctx.accountId),
    }),
    listAllDispositionsChronological(),
  ]);
  const releaseGate = evaluateReleaseGateFromData(
    bundle,
    bundle.batch.batchCode,
    allDispositions,
  );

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
  const contextIssueKey = ctx.extension?.issue?.key?.trim();
  const target = payload.batchCode?.trim() || contextIssueKey || 'VX-904';
  const evaluation = await evaluateReleaseGate(target);
  if (evaluation.jiraIssueKey && evaluation.jiraIssueKey !== contextIssueKey) {
    await assertIssueAccess(evaluation.jiraIssueKey, 'BROWSE_PROJECTS');
  }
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
  const bundle = await getBatchBundleByCodeOrIssue(target);
  if (!bundle) {
    return { ok: false, error: `Batch "${target}" not found.` };
  }
  const qp = await assertQpAuthorized(ctx.accountId, bundle.batch.jiraIssueKey);
  const result = await recordSignedDisposition({
    batchCodeOrIssueKey: bundle.batch.batchCode,
    decision: decision as DispositionDecision,
    rationale: payload.rationale?.trim() || `Authorized ${decision} via Thermal Heartbeat Panel`,
    qpAccountId: qp.accountId,
    qpDisplayName: qp.displayName,
  });
  return result;
});

uiResolver.define('publishReleaseCertificate', async (req) => {
  const ctx = (req.context ?? {}) as ResolverContext;
  const payload = (req.payload ?? {}) as { batchCode?: string };
  const target = payload.batchCode?.trim() || ctx.extension?.issue?.key?.trim();
  if (!target) {
    return { ok: false, error: 'Missing batchCode or Jira issue context.' };
  }
  const bundle = await getBatchBundleByCodeOrIssue(target);
  if (!bundle) {
    return { ok: false, error: `Batch "${target}" not found.` };
  }
  await assertIssueAccess(bundle.batch.jiraIssueKey, 'EDIT_ISSUES');

  const latestDisp = bundle.dispositions[bundle.dispositions.length - 1];
  if (!latestDisp) {
    return {
      ok: false,
      error: 'Sign a Qualified Person (QP) disposition first before publishing a sealed Confluence certificate.',
    };
  }

  const profile = getDrugProfile(bundle.batch.drugClass);
  const thermalState = calculateBatchThermalState(
    bundle.batch.batchCode,
    profile,
    bundle.legs,
    bundle.events,
  );
  const sopTitle =
    (await getSettings(['sop_page_title'])).sop_page_title ??
    `${profile.sopCode}: ${profile.displayName}`;

  return createOrUpdateConfluenceCertificatePage({
    batchCode: bundle.batch.batchCode,
    productName: bundle.batch.productName,
    doses: bundle.batch.doses,
    valueUsd: bundle.batch.valueUsd,
    originHub: bundle.batch.originHub,
    destHub: bundle.batch.destHub,
    jiraIssueKey: bundle.batch.jiraIssueKey,
    sopPageId: bundle.batch.sopPageId,
    sopTitle,
    sopCitation: latestDisp.sopCitation,
    cumulativeMktC: thermalState.cumulativeMktC,
    sopMaxMktC: thermalState.sopMaxMktC,
    remainingBudgetPct: thermalState.remainingBudgetPct,
    riskLevel: thermalState.riskLevel,
    legRows: thermalState.legBreakdowns,
    decision: latestDisp.decision,
    qpDisplayName: latestDisp.qpDisplayName,
    qpAccountId: latestDisp.qpAccountId,
    rationale: latestDisp.rationale,
    prevHash: latestDisp.prevHash,
    recordHash: latestDisp.recordHash,
    timestampIso: latestDisp.timestampIso,
  });
});

uiResolver.define('getConfluenceBylineState', async (req) => {
  const ctx = (req.context ?? {}) as ResolverContext;
  const pageId = ctx.extension?.content?.id?.trim();

  const [sopDetails, propertySnapshot] = await Promise.all([
    pageId ? readConfluenceSopPage(pageId, Boolean(ctx.accountId)) : Promise.resolve(null),
    pageId ? readConfluenceSopProperty(pageId, Boolean(ctx.accountId)) : Promise.resolve(null),
  ]);
  const liveMaxMktC = sopDetails?.parsedMaxMktC ?? null;

  const localSnapshot = await buildSopGovernanceSnapshot(pageId, liveMaxMktC);
  if (localSnapshot.totalBatches > 0) {
    return {
      ok: true,
      ...localSnapshot,
      liveSopTitle: sopDetails?.title ?? null,
      liveSopVersion: sopDetails?.versionNumber ?? null,
    };
  }

  if (propertySnapshot) {
    const adjusted =
      liveMaxMktC !== null
        ? applySopCeilingOverrideToSnapshot(propertySnapshot, liveMaxMktC)
        : propertySnapshot;
    return {
      ok: true,
      ...adjusted,
      liveSopTitle: sopDetails?.title ?? null,
      liveSopVersion: sopDetails?.versionNumber ?? null,
    };
  }

  return {
    ok: true,
    ...localSnapshot,
    liveSopTitle: sopDetails?.title ?? null,
    liveSopVersion: sopDetails?.versionNumber ?? null,
  };
});

export const resolver = uiResolver.getDefinitions();
