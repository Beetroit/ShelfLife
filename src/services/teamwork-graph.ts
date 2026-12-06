import api, { route } from '@forge/api';
import { graph, types } from '@forge/teamwork-graph';
import { calculateBatchThermalState, getDrugProfile } from '../core/thermodynamics';
import type { ColdDepot } from '../core/types';
import { getSettings, type BatchRecord } from '../db/repository';
import { readConfluenceSopPage } from './jira-confluence';

export interface StakeholderContext {
  sopTitle: string;
  sopSection: string;
  sopRuleText: string;
  sopVersion: number;
  sopOwnerName: string;
  sopOwnerAccountId: string | null;
  qualifiedPersons: string[];
  depotTeams: string[];
  twgSource: 'TEAMWORK_GRAPH' | 'REST_FALLBACK';
}

const DEFAULT_SOP_FALLBACK_TEXT =
  'Section 4.2: Cumulative USP <1079> MKT <= 8.0°C and remaining thermal budget > 0% across all transit legs; freeze (< 0.0°C) mandates rejection; QP cryptographic sign-off required (Section 4.3).';

function buildWorkspacePermissions(): types.Permissions[] {
  return [
    {
      accessControls: [
        {
          principals: [{ type: 'ATLASSIAN_WORKSPACE' }],
        },
      ],
    },
  ];
}

function buildBatchDocumentObject(
  batch: BatchRecord,
  siteBaseUrl: string | null,
  summaryText: string,
  riskLabel: string,
): types.DocumentObject {
  const nowIso = new Date().toISOString();
  const base = (siteBaseUrl ?? 'https://shelflife.ckellz.dev').replace(/\/$/, '');
  const targetUrl = batch.jiraIssueKey
    ? `${base}/browse/${batch.jiraIssueKey}`
    : `${base}/?batch=${encodeURIComponent(batch.batchCode)}`;

  return {
    schemaVersion: '1.0',
    id: `shelflife-batch-${batch.batchCode}`,
    updateSequenceNumber: Date.now(),
    displayName: `Batch ${batch.batchCode} — ${batch.productName} (${riskLabel})`,
    description: `${batch.originHub} → ${batch.destHub} · ${batch.doses.toLocaleString('en-US')} doses ($${batch.valueUsd.toLocaleString('en-US')})`,
    url: targetUrl,
    createdAt: batch.createdAt,
    lastUpdatedAt: nowIso,
    permissions: buildWorkspacePermissions(),
    'atlassian:document': {
      type: {
        category: 'DOCUMENT',
        mimeType: 'text/plain',
      },
      content: {
        mimeType: 'text/plain',
        text: summaryText,
      },
      labels: ['shelflife', 'cold-chain', batch.batchCode.toLowerCase(), riskLabel.toLowerCase()],
    },
  };
}

function buildDepotDocumentObject(
  depot: ColdDepot,
  siteBaseUrl: string | null,
): types.DocumentObject {
  const nowIso = new Date().toISOString();
  const base = (siteBaseUrl ?? 'https://shelflife.ckellz.dev').replace(/\/$/, '');
  return {
    schemaVersion: '1.0',
    id: `shelflife-depot-${depot.id}`,
    updateSequenceNumber: Date.now(),
    displayName: `Cold Depot: ${depot.name} (${depot.etaMins}m ETA)`,
    description: `${depot.region} · ${depot.tempBand} · ${depot.freePallets}/${depot.capacityPallets} pallets free`,
    url: `${base}/#depot-${encodeURIComponent(depot.id)}`,
    createdAt: nowIso,
    lastUpdatedAt: nowIso,
    permissions: buildWorkspacePermissions(),
    'atlassian:document': {
      type: {
        category: 'DOCUMENT',
        mimeType: 'text/plain',
      },
      content: {
        mimeType: 'text/plain',
        text: `Cold-storage depot ${depot.name} in ${depot.region}. Temp band: ${depot.tempBand}. Available capacity: ${depot.freePallets}/${depot.capacityPallets} pallets. Reroute ETA: ${depot.etaMins} minutes. Cost: $${depot.rerouteCostUsd}. Team: ${depot.ownerTeamHint}.`,
      },
      labels: ['shelflife', 'cold-depot', depot.id],
    },
  };
}

/**
 * Pushes batch dossiers and backup depots into Teamwork Graph via graph:connector.
 * Returns count of accepted objects (gracefully returns 0 if connector connectionId is not yet configured).
 */
export async function syncBatchesAndDepotsToTwg(
  batches: Array<{ batch: BatchRecord; summaryText: string; riskLabel: string }>,
  depots: ColdDepot[],
  siteBaseUrl: string | null,
  preloadedConnectionId?: string | null,
): Promise<number> {
  const connectionId =
    preloadedConnectionId !== undefined
      ? preloadedConnectionId
      : (await getSettings(['twg_connection_id'])).twg_connection_id;
  if (!connectionId) {
    return 0;
  }

  const objects: types.DocumentObject[] = [
    ...batches.map((b) =>
      buildBatchDocumentObject(b.batch, siteBaseUrl, b.summaryText, b.riskLabel),
    ),
    ...depots.map((d) => buildDepotDocumentObject(d, siteBaseUrl)),
  ];

  if (objects.length === 0) {
    return 0;
  }

  try {
    const res = await graph.setObjects({ objects, connectionId });
    if (!res.success) {
      console.warn('TWG setObjects returned failure:', res.error);
      return 0;
    }
    return res.results?.accepted?.length ?? objects.length;
  } catch (err: unknown) {
    console.warn('TWG setObjects error:', err);
    return 0;
  }
}

export async function syncBundleToTwg(
  batch: BatchRecord,
  summaryText: string,
  riskLabel: string,
): Promise<number> {
  const settings = await getSettings(['twg_connection_id', 'site_base_url']);
  if (!settings.twg_connection_id) {
    return 0;
  }
  return syncBatchesAndDepotsToTwg(
    [{ batch, summaryText, riskLabel }],
    [],
    settings.site_base_url,
    settings.twg_connection_id,
  );
}

async function runWithRetry<T>(fn: () => Promise<T>, maxAttempts = 2): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await fn();
    } catch (err: unknown) {
      lastError = err;
      const msg = err instanceof Error ? err.message : '';
      const nonRetryable = /\b4(0[0134]|22)\b/.test(msg);
      if (nonRetryable || attempt >= maxAttempts) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
    }
  }
  throw lastError;
}

interface TwgPageOwnersPayload {
  data?: {
    confluencePageOwners?: {
      edges?: Array<{
        node?: {
          name?: string;
          accountId?: string;
        } | null;
      } | null>;
    } | null;
  };
}

interface TwgUserTeamsPayload {
  data?: {
    teamworkGraph?: {
      userTeams?: {
        edges?: Array<{
          node?: {
            displayName?: string;
          } | null;
        } | null>;
      } | null;
    } | null;
  };
}

/**
 * Reads SOP owner, Qualified Persons, and regional cold-chain teams using Teamwork Graph
 * Curated Queries with defensive null-checks and automatic Jira/Confluence REST fallback.
 */
export async function getConnectedStakeholders(params: {
  sopPageId: string | null;
  jiraIssueKey: string | null;
  drugClass: BatchRecord['drugClass'];
  useAsUser?: boolean;
}): Promise<StakeholderContext> {
  const profile = getDrugProfile(params.drugClass);
  const settings = await getSettings(['sop_page_id', 'sop_owner_account_id', 'sop_page_title']);
  const sopPageId = params.sopPageId ?? settings.sop_page_id;

  let sopOwnerName = 'QA Stability Lead (Unassigned)';
  let sopOwnerAccountId: string | null = settings.sop_owner_account_id;
  const depotTeams: string[] = ['Lagos Cold-Chain Ops', 'Global Biologics QA'];
  let twgSource: 'TEAMWORK_GRAPH' | 'REST_FALLBACK' = 'REST_FALLBACK';

  const sopPagePromise = sopPageId
    ? readConfluenceSopPage(sopPageId, params.useAsUser ?? false)
    : Promise.resolve(null);

  const twgOwnersPromise =
    params.useAsUser && sopPageId && !sopPageId.startsWith('sop-local-')
      ? runWithRetry(async () => {
          const query = `query shelflife_getConfluencePageOwners($id: ID!) {
            confluencePageOwners(id: $id) {
              edges {
                node {
                  accountId
                  name
                }
              }
            }
          }`;
          const r = await api
            .asUser()
            .requestTeamworkGraph(query, { id: sopPageId }, 'shelflife_getConfluencePageOwners');
          if (!r.ok) {
            throw new Error(`TWG owners query failed: ${r.status}`);
          }
          return (await r.json()) as TwgPageOwnersPayload;
        }).catch((err: unknown) => {
          console.warn('TWG page owners query fell back to REST:', err);
          return null;
        })
      : Promise.resolve(null);

  const [sopPage, ownersRes] = await Promise.all([sopPagePromise, twgOwnersPromise]);
  if (sopPage?.ownerAccountId) {
    sopOwnerAccountId = sopPage.ownerAccountId;
  }

  const firstOwner = ownersRes?.data?.confluencePageOwners?.edges?.find(
    (e) => e?.node && (e.node.name || e.node.accountId),
  )?.node;
  if (firstOwner) {
    sopOwnerName = firstOwner.name ?? sopOwnerName;
    sopOwnerAccountId = firstOwner.accountId ?? sopOwnerAccountId;
    twgSource = 'TEAMWORK_GRAPH';
  }

  // Fallback to Confluence / Jira REST APIs if TWG didn't resolve owner name
  if (sopOwnerName.startsWith('QA Stability Lead') && sopOwnerAccountId) {
    try {
      const jiraClient = params.useAsUser ? api.asUser() : api.asApp();
      const userRes = await jiraClient.requestJira(
        route`/rest/api/3/user?accountId=${sopOwnerAccountId}`,
      );
      if (userRes.ok) {
        const userJson = (await userRes.json()) as { displayName?: string };
        if (userJson.displayName) {
          sopOwnerName = userJson.displayName;
        }
      }
    } catch {
      // keep safe default
    }
  }

  if (params.useAsUser && sopOwnerAccountId) {
    try {
      const teamsRes = await runWithRetry(async () => {
        const query = `query shelflife_getUserTeams($accountId: ID!) {
          teamworkGraph {
            userTeams(id: $accountId) {
              edges {
                node {
                  displayName
                }
              }
            }
          }
        }`;
        const r = await api
          .asUser()
          .requestTeamworkGraph(
            query,
            { accountId: sopOwnerAccountId },
            'shelflife_getUserTeams',
          );
        if (!r.ok) throw new Error(`TWG userTeams failed: ${r.status}`);
        return (await r.json()) as TwgUserTeamsPayload;
      });

      const names = (teamsRes.data?.teamworkGraph?.userTeams?.edges ?? [])
        .map((e) => e?.node?.displayName)
        .filter((n): n is string => Boolean(n));
      if (names.length > 0) {
        depotTeams.splice(0, depotTeams.length, ...names);
        twgSource = 'TEAMWORK_GRAPH';
      }
    } catch {
      // REST fallback already populated default cold-chain teams
    }
  }

  return {
    sopTitle:
      sopPage?.title ??
      settings.sop_page_title ??
      `${profile.sopCode}: ${profile.displayName} Stability Protocol`,
    sopSection: profile.sopSection,
    sopRuleText: sopPage?.excerptText || profile.sopRuleText || DEFAULT_SOP_FALLBACK_TEXT,
    sopVersion: sopPage?.versionNumber ?? 1,
    sopOwnerName,
    sopOwnerAccountId,
    qualifiedPersons: [
      sopOwnerName.startsWith('QA Stability Lead')
        ? 'Dr. Amaka Okafor (Qualified Person)'
        : `${sopOwnerName} (Qualified Person)`,
      'Dr. Lukas Weber (EU GDP Lead QP)',
    ],
    depotTeams,
    twgSource,
  };
}

export function buildBatchTwgSummary(batch: BatchRecord): {
  summaryText: string;
  riskLabel: string;
} {
  const profile = getDrugProfile(batch.drugClass);
  const state = calculateBatchThermalState(batch.batchCode, profile, [], []);
  return {
    summaryText: `Batch ${batch.batchCode} (${batch.productName}), route ${batch.originHub} to ${batch.destHub}, ${batch.doses} doses ($${batch.valueUsd}), status ${batch.status}, SOP ${profile.sopCode} (${profile.sopSection}), max MKT ${state.sopMaxMktC}°C.`,
    riskLabel: batch.status,
  };
}
