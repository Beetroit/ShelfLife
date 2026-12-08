export type DrugClass =
  | 'insulin_2_8c'
  | 'mrna_ultra_cold'
  | 'mab_biologic_2_8c'
  | 'pediatric_vaccine_2_8c';

export type RiskLevel = 'HEALTHY' | 'WARNING' | 'CRITICAL' | 'BREACHED';

export type DispositionDecision = 'REROUTE' | 'QUARANTINE' | 'DESTROY';

export interface DrugStabilityProfile {
  drugClass: DrugClass;
  displayName: string;
  safeMinC: number;
  safeMaxC: number;
  sopMaxMktC: number;
  activationEnergyKjMol: number;
  /** Equivalent excursion hours at safeMaxC (or reference ceiling) before thermal budget reaches 0%. */
  maxEquivalentExcursionHours: number;
  /** Freeze threshold in Celsius below which structural damage occurs immediately (null for ultra-cold). */
  freezeDamageBelowC: number | null;
  sopCode: string;
  sopSection: string;
  sopRuleText: string;
}

export interface TransitLegInput {
  legNumber: number;
  hubName: string;
  carrier: string;
  avgTempC: number;
  peakTempC: number;
  durationMins: number;
  startedAtIso: string;
  endedAtIso: string | null;
}

export interface TelemetryReadingInput {
  id: string;
  sensorId: string;
  tempC: number;
  ambientC: number;
  durationMins: number;
  recordedAtIso: string;
  location: string;
}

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
  drugClass: DrugClass;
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

export interface ColdDepot {
  id: string;
  name: string;
  region: string;
  tempBand: string;
  capacityPallets: number;
  freePallets: number;
  etaMins: number;
  rerouteCostUsd: number;
  ownerTeamHint: string;
}

export interface RescueOptimizerInput {
  batchCode: string;
  doses: number;
  valueUsd: number;
  thermalState: BatchThermalState;
  depots: ColdDepot[];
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

export interface DispositionHashPayload {
  prevHash: string;
  batchId: string;
  mktC: number;
  remainingBudgetPct: number;
  decision: DispositionDecision;
  qpAccountId: string;
  qpDisplayName: string;
  rationale: string;
  sopCitation: string;
  sopPageId: string;
  sopPageVersion: number;
  timestampIso: string;
}

export interface LedgerDispositionRecord extends DispositionHashPayload {
  id: string;
  recordHash: string;
  chainSeq?: number;
}

export interface LedgerVerificationResult {
  valid: boolean;
  checkedCount: number;
  brokenIndex: number | null;
  reason: string | null;
}
