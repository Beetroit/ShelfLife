export type RiskLevel = 'HEALTHY' | 'WARNING' | 'CRITICAL' | 'BREACHED';
export type DispositionDecision = 'REROUTE' | 'QUARANTINE' | 'DESTROY';

export interface LegThermalBreakdown {
  legNumber: number;
  hubName: string;
  carrier: string;
  durationMins: number;
  avgTempC: number;
  peakTempC: number;
  legMktC: number;
  budgetBurnedPct: number;
  cumulativeBudgetAfterPct: number;
}

export interface BatchThermalState {
  batchCode: string;
  drugClass: string;
  cumulativeMktC: number;
  sopMaxMktC: number;
  safeMinC: number;
  safeMaxC: number;
  latestTempC: number;
  latestLegMktC: number;
  totalDurationMins: number;
  budgetBurnedPct: number;
  remainingBudgetPct: number;
  spoilageCountdownMins: number | null;
  singleExcursionLooksSafe: boolean;
  cumulativeBreached: boolean;
  freezeDamaged: boolean;
  riskLevel: RiskLevel;
  legBreakdowns: LegThermalBreakdown[];
}

export interface BatchRecord {
  id: string;
  batchCode: string;
  productName: string;
  drugClass: string;
  doses: number;
  valueUsd: number;
  jiraIssueKey: string | null;
  sopPageId: string | null;
  sopPageVersion: number;
  originHub: string;
  destHub: string;
  status: string;
}

export interface ColdDepot {
  id: string;
  name: string;
  region: string;
  tempBand: string;
  capacityPallets: number;
  freePallets: number;
  etaMins: number;
  rerouteCostUsd: number;
}

export interface RescueOption {
  rank: number;
  decision: DispositionDecision;
  title: string;
  depotId: string | null;
  depotName: string | null;
  etaMins: number | null;
  marginBeforeSpoilageMins: number | null;
  dosesSaved: number;
  estimatedValueSavedUsd: number;
  actionCostUsd: number;
  netRoiUsd: number;
  feasible: boolean;
  rationale: string;
}

export interface LedgerDispositionRecord {
  id: string;
  batchId: string;
  decision: DispositionDecision;
  mktC: number;
  remainingBudgetPct: number;
  qpDisplayName: string;
  rationale: string;
  sopCitation: string;
  prevHash: string;
  recordHash: string;
  timestampIso: string;
}

export interface LedgerVerificationResult {
  valid: boolean;
  checkedCount: number;
  brokenIndex: number | null;
  reason: string | null;
}

export interface DashboardBatchItem {
  batch: BatchRecord;
  thermalState: BatchThermalState;
  rescueOptions: RescueOption[];
  dispositions: LedgerDispositionRecord[];
  sopCitation: string;
}

export interface DashboardPayload {
  ok: boolean;
  isAdmin?: boolean;
  kpis: {
    totalBatches: number;
    activeExcursions: number;
    breachedCount: number;
    totalDosesProtected: number;
    totalValueProtectedUsd: number;
    ledgerValid: boolean;
    ledgerCount: number;
  };
  batches: DashboardBatchItem[];
  depots: ColdDepot[];
  dispositions: LedgerDispositionRecord[];
  ledgerVerification: LedgerVerificationResult;
  webtriggerUrl: string | null;
  telemetrySecret?: string | null;
  twgConnected?: boolean;
  qpGroupName?: string;
  qpAccountIds?: string;
  sopPageId: string | null;
  sopPageTitle: string | null;
  siteBaseUrl: string | null;
  seedResult?: {
    sopPageId: string;
    sopPageTitle: string;
    vx904IssueKey: string | null;
    vc511IssueKey: string | null;
    twgSyncedCount: number;
  };
}

export interface ReleaseGateEvaluation {
  found: boolean;
  allowed: boolean;
  batchCode: string;
  jiraIssueKey: string | null;
  sopCitation: string;
  reason: string;
  failedChecks: string[];
  ledgerIntegrityValid: boolean;
}

export interface StakeholderContext {
  sopTitle: string;
  sopSection: string;
  sopRuleText: string;
  sopVersion: number;
  sopOwnerName: string;
  qualifiedPersons: string[];
  depotTeams: string[];
  twgSource: 'TEAMWORK_GRAPH' | 'REST_FALLBACK';
}

export interface IssuePanelPayload {
  ok: boolean;
  linked: boolean;
  message?: string;
  batch?: BatchRecord;
  thermalState?: BatchThermalState;
  rescueOptions?: RescueOption[];
  releaseGate?: ReleaseGateEvaluation;
  stakeholders?: StakeholderContext;
  dispositions?: LedgerDispositionRecord[];
  ledgerVerification?: LedgerVerificationResult;
}

export interface ConfluenceBylinePayload {
  ok: boolean;
  pageId: string | null;
  isDirectSopPage: boolean;
  sopMaxMktCeilingC?: number;
  liveSopTitle?: string | null;
  liveSopVersion?: number | null;
  totalBatches: number;
  totalDoses: number;
  totalValueUsd: number;
  batches: Array<{ batch: BatchRecord; thermalState: BatchThermalState }>;
}
