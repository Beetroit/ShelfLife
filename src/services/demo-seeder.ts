import { calculateSegmentBurnPct, getDrugProfile } from '../core/thermodynamics';
import type { ColdDepot, TransitLegInput } from '../core/types';
import {
  clearTelemetryAndLogsForReset,
  getSetting,
  insertTransitLeg,
  setSettings,
  upsertBatch,
  upsertColdDepot,
  type BatchRecord,
} from '../db/repository';
import {
  createColdChainJiraIssue,
  detectJiraProjectKey,
  ensureConfluenceSopPage,
  getSiteBaseUrl,
  jiraIssueExists,
  resolveDefaultIssueTypeName,
} from './jira-confluence';
import { syncConfluenceSopProperty } from './sop-sync';

export interface SeedDemoResult {
  seededBatches: number;
  seededDepots: number;
  jiraProjectKey: string | null;
  vx904IssueKey: string | null;
  vc511IssueKey: string | null;
  sopPageId: string;
  sopPageTitle: string;
  siteBaseUrl: string | null;
  twgSyncedCount: number;
}

export type OnSeedCompletedHook = (
  batches: BatchRecord[],
  depots: ColdDepot[],
  siteBaseUrl: string | null,
) => Promise<number>;

const DEMO_DEPOTS: ColdDepot[] = [
  {
    id: 'depot-lagos-b',
    name: 'Lagos PharmaVault B',
    region: 'West Africa',
    tempBand: '2–8°C',
    capacityPallets: 24,
    freePallets: 6,
    etaMins: 45,
    rerouteCostUsd: 8500,
    ownerTeamHint: 'Lagos Cold-Chain Ops',
  },
  {
    id: 'depot-ikeja',
    name: 'Ikeja CryoHub',
    region: 'West Africa',
    tempBand: '2–8°C / -70°C',
    capacityPallets: 18,
    freePallets: 4,
    etaMins: 80,
    rerouteCostUsd: 6200,
    ownerTeamHint: 'Ikeja Logistics',
  },
  {
    id: 'depot-tema',
    name: 'Tema Port ColdStore',
    region: 'West Africa',
    tempBand: '2–8°C',
    capacityPallets: 32,
    freePallets: 11,
    etaMins: 140,
    rerouteCostUsd: 11000,
    ownerTeamHint: 'Ghana Cold Depot Team',
  },
];

interface SeedBatchSpec {
  batch: BatchRecord;
  legs: TransitLegInput[];
}

function buildDemoBatchSpecs(sopPageId: string, sopVersion: number): SeedBatchSpec[] {
  const nowIso = new Date().toISOString();
  return [
    {
      batch: {
        id: 'batch-vx-904',
        batchCode: 'VX-904',
        productName: 'Insulin Glargine (40,000 Vials)',
        drugClass: 'insulin_2_8c',
        doses: 40000,
        valueUsd: 1840000,
        jiraIssueKey: null,
        sopPageId,
        sopPageVersion: sopVersion,
        originHub: 'Frankfurt (FRA)',
        destHub: 'Lagos Hub (LOS)',
        status: 'ACTIVE_TRANSIT',
        createdAt: nowIso,
      },
      legs: [
        {
          legNumber: 1,
          hubName: 'Frankfurt Apron',
          carrier: 'Lufthansa Cargo',
          avgTempC: 10.4,
          peakTempC: 11.2,
          durationMins: 240,
          startedAtIso: '2026-12-02T07:00:00.000Z',
          endedAtIso: '2026-12-02T11:00:00.000Z',
        },
        {
          legNumber: 2,
          hubName: 'Air Transit FRA → LOS',
          carrier: 'Lufthansa Cargo',
          avgTempC: 4.5,
          peakTempC: 5.0,
          durationMins: 480,
          startedAtIso: '2026-12-02T11:30:00.000Z',
          endedAtIso: '2026-12-02T19:30:00.000Z',
        },
      ],
    },
    {
      batch: {
        id: 'batch-mr-208',
        batchCode: 'MR-208',
        productName: 'mRNA Oncology Therapy',
        drugClass: 'mrna_ultra_cold',
        doses: 12000,
        valueUsd: 3200000,
        jiraIssueKey: null,
        sopPageId,
        sopPageVersion: sopVersion,
        originHub: 'Zurich (ZRH)',
        destHub: 'Nairobi (NBO)',
        status: 'ACTIVE_TRANSIT',
        createdAt: nowIso,
      },
      legs: [
        {
          legNumber: 1,
          hubName: 'Zurich Cryo Vault',
          carrier: 'Swiss WorldCargo',
          avgTempC: -58.2,
          peakTempC: -57.0,
          durationMins: 110,
          startedAtIso: '2026-12-03T04:00:00.000Z',
          endedAtIso: '2026-12-03T05:50:00.000Z',
        },
        {
          legNumber: 2,
          hubName: 'Air Transit ZRH → NBO',
          carrier: 'Swiss WorldCargo',
          avgTempC: -71.0,
          peakTempC: -68.5,
          durationMins: 420,
          startedAtIso: '2026-12-03T08:00:00.000Z',
          endedAtIso: '2026-12-03T15:00:00.000Z',
        },
      ],
    },
    {
      batch: {
        id: 'batch-vc-511',
        batchCode: 'VC-511',
        productName: 'Pediatric Conjugate Vaccine',
        drugClass: 'pediatric_vaccine_2_8c',
        doses: 8500,
        valueUsd: 420000,
        jiraIssueKey: null,
        sopPageId,
        sopPageVersion: sopVersion,
        originHub: 'Mumbai (BOM)',
        destHub: 'Accra (ACC)',
        status: 'BREACHED',
        createdAt: nowIso,
      },
      legs: [
        {
          legNumber: 1,
          hubName: 'Mumbai Customs Bay',
          carrier: 'Emirates SkyCargo',
          avgTempC: 11.4,
          peakTempC: 12.8,
          durationMins: 320,
          startedAtIso: '2026-12-03T01:00:00.000Z',
          endedAtIso: '2026-12-03T06:20:00.000Z',
        },
        {
          legNumber: 2,
          hubName: 'Accra Receiving Dock',
          carrier: 'Emirates SkyCargo',
          avgTempC: 9.8,
          peakTempC: 10.9,
          durationMins: 210,
          startedAtIso: '2026-12-04T09:00:00.000Z',
          endedAtIso: '2026-12-04T12:30:00.000Z',
        },
      ],
    },
    {
      batch: {
        id: 'batch-bl-772',
        batchCode: 'BL-772',
        productName: 'Monoclonal Antibody Therapy',
        drugClass: 'mab_biologic_2_8c',
        doses: 25000,
        valueUsd: 2100000,
        jiraIssueKey: null,
        sopPageId,
        sopPageVersion: sopVersion,
        originHub: 'Brussels (BRU)',
        destHub: 'Johannesburg (JNB)',
        status: 'ACTIVE_TRANSIT',
        createdAt: nowIso,
      },
      legs: [
        {
          legNumber: 1,
          hubName: 'Brussels BioHub',
          carrier: 'DHL Medical Express',
          avgTempC: 4.3,
          peakTempC: 5.4,
          durationMins: 300,
          startedAtIso: '2026-12-04T05:00:00.000Z',
          endedAtIso: '2026-12-04T10:00:00.000Z',
        },
        {
          legNumber: 2,
          hubName: 'Air Transit BRU → JNB',
          carrier: 'DHL Medical Express',
          avgTempC: 4.8,
          peakTempC: 6.1,
          durationMins: 540,
          startedAtIso: '2026-12-04T11:00:00.000Z',
          endedAtIso: '2026-12-04T20:00:00.000Z',
        },
      ],
    },
  ];
}

export async function seedDemoCrisisWorld(
  onSeedCompleted?: OnSeedCompletedHook,
  seededByAccountId?: string,
): Promise<SeedDemoResult> {
  const [siteBaseUrl, projectKey, sopDetails] = await Promise.all([
    getSiteBaseUrl(),
    detectJiraProjectKey(),
    ensureConfluenceSopPage(),
  ]);

  const sopPageId = sopDetails?.pageId ?? 'sop-local-104';
  const sopPageTitle =
    sopDetails?.title ??
    'SOP-COLD-104: Insulin Glargine 2–8°C Stability & Excursion Release Protocol';
  const sopPageVersion = sopDetails?.versionNumber ?? 1;

  const settingsToWrite: Record<string, string> = {
    sop_page_id: sopPageId,
    sop_page_title: sopPageTitle,
    sop_page_version: String(sopPageVersion),
  };
  if (siteBaseUrl) {
    settingsToWrite.site_base_url = siteBaseUrl;
  }
  if (sopDetails?.ownerAccountId) {
    settingsToWrite.sop_owner_account_id = sopDetails.ownerAccountId;
  }
  if (seededByAccountId) {
    const existingQpIds = await getSetting('qp_account_ids');
    if (!existingQpIds?.trim()) {
      settingsToWrite.qp_account_ids = seededByAccountId;
    }
  }

  await Promise.all([
    setSettings(settingsToWrite),
    clearTelemetryAndLogsForReset(),
  ]);

  const specs = buildDemoBatchSpecs(sopPageId, sopPageVersion);

  // Reuse previously created demo Jira issues if they still exist on the site to keep resets tidy
  let vx904IssueKey: string | null = null;
  let vc511IssueKey: string | null = null;

  if (projectKey) {
    const issueTypeName = await resolveDefaultIssueTypeName(projectKey);
    const [existingVx, existingVc] = await Promise.all([
      getExistingOrCreateDemoIssue({
        settingKey: 'demo_vx904_issue_key',
        projectKey,
        issueTypeName,
        summary: '[COLD-CHAIN] Batch VX-904 — Insulin Glargine (40,000 doses / $1.84M) FRA → LOS',
        descriptionParagraphs: [
          'Batch VX-904 carries 40,000 doses of Insulin Glargine ($1,840,000) from Frankfurt (FRA) to Lagos Hub (LOS).',
          'Leg 1 in Frankfurt already burned ~74% of cumulative USP <1079> stability budget. Monitor Lagos tarmac telemetry and prevent unauthorized release without QP cryptographic sign-off.',
        ],
        labels: ['shelflife', 'batch-vx-904', 'cold-chain'],
      }),
      getExistingOrCreateDemoIssue({
        settingKey: 'demo_vc511_issue_key',
        projectKey,
        issueTypeName,
        summary: '[BREACHED] Batch VC-511 — Pediatric Vaccine (8,500 doses / $420K) BOM → ACC',
        descriptionParagraphs: [
          'Batch VC-511 exceeded SOP-COLD-104 Section 4.2 cumulative MKT ceiling (> 8.0°C) with 0% thermal stability budget remaining.',
          'Release Gate Status: BLOCKED. Any transition to Done/Released must be refused.',
        ],
        labels: ['shelflife', 'batch-vc-511', 'shelflife-release-blocked'],
      }),
    ]);
    vx904IssueKey = existingVx;
    vc511IssueKey = existingVc;
  }

  specs[0].batch.jiraIssueKey = vx904IssueKey;
  specs[2].batch.jiraIssueKey = vc511IssueKey;

  const seededBatches: BatchRecord[] = specs.map((s) => s.batch);
  await Promise.all([
    ...specs.flatMap((spec) => {
      const profile = getDrugProfile(spec.batch.drugClass);
      return [
        upsertBatch(spec.batch),
        ...spec.legs.map((leg) => {
          const burn = calculateSegmentBurnPct(leg.avgTempC, leg.durationMins, profile);
          return insertTransitLeg(
            `${spec.batch.id}-leg-${leg.legNumber}`,
            spec.batch.id,
            leg,
            burn,
          );
        }),
      ];
    }),
    ...DEMO_DEPOTS.map((depot) => upsertColdDepot(depot)),
  ]);

  const [twgSyncedCount] = await Promise.all([
    onSeedCompleted
      ? onSeedCompleted(seededBatches, DEMO_DEPOTS, siteBaseUrl)
      : Promise.resolve(0),
    syncConfluenceSopProperty(sopPageId),
  ]);

  return {
    seededBatches: seededBatches.length,
    seededDepots: DEMO_DEPOTS.length,
    jiraProjectKey: projectKey,
    vx904IssueKey,
    vc511IssueKey,
    sopPageId,
    sopPageTitle,
    siteBaseUrl,
    twgSyncedCount,
  };
}

async function getExistingOrCreateDemoIssue(params: {
  settingKey: string;
  projectKey: string;
  issueTypeName: string;
  summary: string;
  descriptionParagraphs: string[];
  labels: string[];
}): Promise<string | null> {
  const savedKey = await getSetting(params.settingKey);
  if (savedKey && (await jiraIssueExists(savedKey))) {
    return savedKey;
  }
  const createdKey = await createColdChainJiraIssue({
    projectKey: params.projectKey,
    issueTypeName: params.issueTypeName,
    summary: params.summary,
    descriptionParagraphs: params.descriptionParagraphs,
    labels: params.labels,
  });
  if (createdKey) {
    await setSettings({ [params.settingKey]: createdKey });
  }
  return createdKey;
}
