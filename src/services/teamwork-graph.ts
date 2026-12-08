import api, { getAppContext, route } from '@forge/api';
import { graph, types } from '@forge/teamwork-graph';
import type { ColdDepot } from '../core/types';
import { getDrugProfile } from '../core/thermodynamics';
import { getSettings, type BatchRecord } from '../db/repository';
import { parseCsvSet } from './authz';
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
  const portalBase = 'https://shelflife.ckellz.dev';
  const siteBase = siteBaseUrl ? siteBaseUrl.replace(/\/$/, '') : null;
  const targetUrl =
    batch.jiraIssueKey && siteBase
      ? `${siteBase}/browse/${batch.jiraIssueKey}`
      : `${portalBase}/?batch=${encodeURIComponent(batch.batchCode)}`;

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
  void siteBaseUrl;
  const nowIso = new Date().toISOString();
  return {
    schemaVersion: '1.0',
    id: `shelflife-depot-${depot.id}`,
    updateSequenceNumber: Date.now(),
    displayName: `Cold Depot: ${depot.name} (${depot.etaMins}m ETA)`,
    description: `${depot.region} · ${depot.tempBand} · ${depot.freePallets}/${depot.capacityPallets} pallets free`,
    url: `https://shelflife.ckellz.dev/?depot=${encodeURIComponent(depot.id)}#arch`,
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

  const BATCH_SIZE = 100;
  let totalAccepted = 0;
  try {
    for (let i = 0; i < objects.length; i += BATCH_SIZE) {
      const chunk = objects.slice(i, i + BATCH_SIZE);
      const res = await graph.setObjects({ objects: chunk, connectionId });
      const acceptedCount = res.results?.accepted?.length ?? (res.success ? chunk.length : 0);
      const rejected = res.results?.rejected ?? [];
      if (!res.success || rejected.length > 0) {
        console.warn('TWG setObjects partial/full failure:', {
          connectionId,
          batchIndex: Math.floor(i / BATCH_SIZE),
          acceptedCount,
          rejectedCount: rejected.length,
          rejected,
          error: res.error,
        });
      }
      totalAccepted += acceptedCount;
    }
    return totalAccepted;
  } catch (err: unknown) {
    console.warn('TWG setObjects error:', err);
    return totalAccepted;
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
  errors?: Array<{ message?: string }>;
  data?: {
    confluencePageOwners?: {
      edges?: Array<{
        node?: {
          id?: string;
          name?: string;
          accountId?: string;
        } | null;
      } | null>;
    } | null;
  };
}

interface TwgUserTeamsPayload {
  errors?: Array<{ message?: string }>;
  data?: {
    atlassianUserInTeams?: {
      edges?: Array<{
        node?: {
          id?: string;
          displayName?: string;
        } | null;
      } | null>;
    } | null;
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

function getSafeCloudId(): string | null {
  try {
    const ctx = getAppContext();
    return ctx.installation?.contexts?.[0]?.cloudId?.trim() || null;
  } catch {
    return null;
  }
}

function toConfluencePageAri(pageId: string, cloudId: string | null): string {
  if (pageId.startsWith('ari:')) return pageId;
  return cloudId ? `ari:cloud:confluence:${cloudId}:page/${pageId}` : pageId;
}

function toUserAri(accountId: string): string {
  return accountId.startsWith('ari:') ? accountId : `ari:cloud:identity::user/${accountId}`;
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
  const settings = await getSettings([
    'sop_page_id',
    'sop_owner_account_id',
    'sop_page_title',
    'qp_account_ids',
  ]);
  const sopPageId = params.sopPageId ?? settings.sop_page_id;
  const cloudId = getSafeCloudId();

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
            confluencePageOwners(id: $id, first: 10) {
              edges {
                node {
                  ... on AtlassianUser {
                    id
                    accountId
                    name
                  }
                }
              }
            }
          }`;
          const pageAri = toConfluencePageAri(sopPageId, cloudId);
          const r = await api
            .asUser()
            .requestTeamworkGraph(query, { id: pageAri }, 'shelflife_getConfluencePageOwners');
          if (!r.ok) {
            throw new Error(`TWG owners query failed: ${r.status}`);
          }
          const payload = (await r.json()) as TwgPageOwnersPayload;
          if (payload.errors?.length) {
            throw new Error(payload.errors.map((e) => e.message ?? 'GraphQL error').join('; '));
          }
          return payload;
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
        const query = `query shelflife_getUserTeams($userId: ID!) {
          atlassianUserInTeams(userId: $userId, first: 20) {
            edges {
              node {
                ... on AtlassianTeam {
                  id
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
            { userId: toUserAri(sopOwnerAccountId!) },
            'shelflife_getUserTeams',
          );
        if (!r.ok) throw new Error(`TWG userTeams failed: ${r.status}`);
        const payload = (await r.json()) as TwgUserTeamsPayload;
        if (payload.errors?.length) {
          throw new Error(payload.errors.map((e) => e.message ?? 'GraphQL error').join('; '));
        }
        return payload;
      });

      const edges =
        teamsRes.data?.atlassianUserInTeams?.edges ??
        teamsRes.data?.teamworkGraph?.userTeams?.edges ??
        [];
      const names = edges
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

  const configuredQpIds = Array.from(parseCsvSet(settings.qp_account_ids)).slice(0, 5);
  const resolvedQps: string[] = [];
  if (configuredQpIds.length > 0) {
    const jiraClient = params.useAsUser ? api.asUser() : api.asApp();
    const lookups = await Promise.allSettled(
      configuredQpIds.map(async (id) => {
        if (id === sopOwnerAccountId && !sopOwnerName.startsWith('QA Stability Lead')) {
          return `${sopOwnerName} (Qualified Person)`;
        }
        const uRes = await jiraClient.requestJira(route`/rest/api/3/user?accountId=${id}`);
        if (uRes.ok) {
          const uJson = (await uRes.json()) as { displayName?: string };
          if (uJson.displayName) return `${uJson.displayName} (Qualified Person)`;
        }
        return `QP (${id.slice(0, 10)})`;
      }),
    );
    for (const item of lookups) {
      if (item.status === 'fulfilled') resolvedQps.push(item.value);
    }
  }
  if (resolvedQps.length === 0) {
    resolvedQps.push(
      sopOwnerName.startsWith('QA Stability Lead')
        ? 'QA Stability Lead (Pending QP Roster)'
        : `${sopOwnerName} (Qualified Person)`,
    );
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
    qualifiedPersons: resolvedQps,
    depotTeams,
    twgSource,
  };
}
