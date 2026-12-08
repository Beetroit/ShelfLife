import api, { route } from '@forge/api';
import { calculateBatchThermalState, getDrugProfile } from '../core/thermodynamics';
import type { BatchThermalState, RiskLevel } from '../core/types';
import { type BatchRecord, listAllBatchBundles } from '../db/repository';

const SOP_SUMMARY_PROP_KEY = 'shelflife-governed-summary';

export interface SopGovernanceBatchItem {
  batch: BatchRecord;
  thermalState: BatchThermalState;
}

export interface SopGovernanceSnapshot {
  pageId: string | null;
  isDirectSopPage: boolean;
  sopMaxMktCeilingC: number;
  totalBatches: number;
  totalDoses: number;
  totalValueUsd: number;
  batches: SopGovernanceBatchItem[];
  updatedAtIso: string;
}

interface ConfluencePropertyItem {
  id: string;
  key: string;
  value?: unknown;
  version?: { number?: number };
}

interface ConfluencePropertiesListResponse {
  results?: ConfluencePropertyItem[];
}

export function applySopCeilingOverrideToSnapshot(
  snapshot: SopGovernanceSnapshot,
  sopCeilingC: number,
): SopGovernanceSnapshot {
  const updatedBatches = snapshot.batches.map((item) => {
    if (item.thermalState.safeMaxC <= 0) {
      return item;
    }
    const breached =
      item.thermalState.freezeDamaged ||
      item.thermalState.remainingBudgetPct <= 0 ||
      item.thermalState.cumulativeMktC > sopCeilingC;
    const riskLevel: RiskLevel =
      breached || item.thermalState.remainingBudgetPct <= 0
        ? 'BREACHED'
        : item.thermalState.remainingBudgetPct <= 25
          ? 'CRITICAL'
          : item.thermalState.remainingBudgetPct <= 60
            ? 'WARNING'
            : 'HEALTHY';
    return {
      ...item,
      thermalState: {
        ...item.thermalState,
        sopMaxMktC: sopCeilingC,
        cumulativeBreached: breached,
        riskLevel,
      },
    };
  });

  return {
    ...snapshot,
    sopMaxMktCeilingC: sopCeilingC,
    batches: updatedBatches,
  };
}

export async function buildSopGovernanceSnapshot(
  pageId?: string,
  sopCeilingOverrideC?: number | null,
): Promise<SopGovernanceSnapshot> {
  const cleanPageId = pageId?.trim() || undefined;
  const allBundles = await listAllBatchBundles();

  const matchingBundles = cleanPageId
    ? allBundles.filter((b) => b.batch.sopPageId === cleanPageId)
    : [];
  const isDirectSopPage = matchingBundles.length > 0;
  const relevantBundles = isDirectSopPage ? matchingBundles : allBundles;
  const ceiling =
    sopCeilingOverrideC !== undefined && sopCeilingOverrideC !== null && Number.isFinite(sopCeilingOverrideC)
      ? sopCeilingOverrideC
      : 8.0;

  const batches = relevantBundles.map(({ batch, legs, events }) => {
    const profile = getDrugProfile(batch.drugClass);
    const applyOverride =
      sopCeilingOverrideC !== undefined && sopCeilingOverrideC !== null && profile.safeMaxC > 0
        ? sopCeilingOverrideC
        : undefined;
    const fullState = calculateBatchThermalState(
      batch.batchCode,
      profile,
      legs,
      events,
      applyOverride,
    );
    // Trim legBreakdowns from Confluence property snapshot to stay safely under Confluence's 32 KB limit
    const thermalState: BatchThermalState = { ...fullState, legBreakdowns: [] };
    return { batch, thermalState };
  });

  const totalDoses = batches.reduce((sum, item) => sum + item.batch.doses, 0);
  const totalValueUsd = batches.reduce((sum, item) => sum + item.batch.valueUsd, 0);

  return {
    pageId: cleanPageId ?? null,
    isDirectSopPage,
    sopMaxMktCeilingC: ceiling,
    totalBatches: batches.length,
    totalDoses,
    totalValueUsd,
    batches,
    updatedAtIso: new Date().toISOString(),
  };
}

/**
 * Syncs governed cargo summary to a Confluence page property so cross-product
 * Confluence modules (whose Forge SQL store is installation-isolated from Jira)
 * display live telemetry and risk status without extra permissions.
 */
export async function syncConfluenceSopProperty(
  sopPageId: string | null | undefined,
): Promise<boolean> {
  const cleanPageId = sopPageId?.trim();
  if (!cleanPageId || cleanPageId.startsWith('sop-local-')) {
    return false;
  }

  try {
    const snapshot = await buildSopGovernanceSnapshot(cleanPageId);
    const listRes = await api
      .asApp()
      .requestConfluence(
        route`/wiki/api/v2/pages/${cleanPageId}/properties?key=${SOP_SUMMARY_PROP_KEY}`,
      );

    if (!listRes.ok) {
      console.warn('Confluence SOP property lookup skipped:', listRes.status);
      return false;
    }

    const listData = (await listRes.json()) as ConfluencePropertiesListResponse;
    const existing = listData.results?.find((item) => item.key === SOP_SUMMARY_PROP_KEY);

    if (existing) {
      const nextVersion = (existing.version?.number ?? 1) + 1;
      const updateRes = await api
        .asApp()
        .requestConfluence(
          route`/wiki/api/v2/pages/${cleanPageId}/properties/${existing.id}`,
          {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              key: SOP_SUMMARY_PROP_KEY,
              value: snapshot,
              version: { number: nextVersion, message: 'Synced ShelfLife cold-chain summary' },
            }),
          },
        );
      if (!updateRes.ok) {
        console.warn('Failed updating Confluence SOP property:', updateRes.status);
      }
      return updateRes.ok;
    }

    const createRes = await api
      .asApp()
      .requestConfluence(route`/wiki/api/v2/pages/${cleanPageId}/properties`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          key: SOP_SUMMARY_PROP_KEY,
          value: snapshot,
        }),
      });
    if (!createRes.ok) {
      console.warn('Failed creating Confluence SOP property:', createRes.status);
    }
    return createRes.ok;
  } catch (err: unknown) {
    console.warn('Confluence SOP property sync failed:', err);
    return false;
  }
}

export async function readConfluenceSopProperty(
  sopPageId: string,
  useAsUser = false,
): Promise<SopGovernanceSnapshot | null> {
  const cleanPageId = sopPageId.trim();
  if (!cleanPageId || cleanPageId.startsWith('sop-local-')) {
    return null;
  }

  const fetchWithClient = async (asUser: boolean): Promise<SopGovernanceSnapshot | null> => {
    try {
      const client = asUser ? api.asUser() : api.asApp();
      const res = await client.requestConfluence(
        route`/wiki/api/v2/pages/${cleanPageId}/properties?key=${SOP_SUMMARY_PROP_KEY}`,
      );
      if (!res.ok) return null;
      const data = (await res.json()) as ConfluencePropertiesListResponse;
      const item = data.results?.find((entry) => entry.key === SOP_SUMMARY_PROP_KEY);
      if (!item || typeof item.value !== 'object' || item.value === null) {
        return null;
      }
      const parsed = item.value as Partial<SopGovernanceSnapshot>;
      if (typeof parsed.totalBatches !== 'number' || !Array.isArray(parsed.batches)) {
        return null;
      }
      return {
        pageId: cleanPageId,
        isDirectSopPage: true,
        sopMaxMktCeilingC:
          typeof parsed.sopMaxMktCeilingC === 'number' ? parsed.sopMaxMktCeilingC : 8.0,
        totalBatches: parsed.totalBatches,
        totalDoses: typeof parsed.totalDoses === 'number' ? parsed.totalDoses : 0,
        totalValueUsd: typeof parsed.totalValueUsd === 'number' ? parsed.totalValueUsd : 0,
        batches: parsed.batches,
        updatedAtIso:
          typeof parsed.updatedAtIso === 'string' ? parsed.updatedAtIso : new Date().toISOString(),
      };
    } catch (err: unknown) {
      console.warn('Confluence SOP property read error:', err);
      return null;
    }
  };

  if (useAsUser) {
    // Enforce user authorization strictly; never escalate to asApp() on failure/403
    return fetchWithClient(true);
  }
  return fetchWithClient(false);
}
