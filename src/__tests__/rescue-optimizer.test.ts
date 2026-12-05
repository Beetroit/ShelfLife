import { describe, expect, it } from 'vitest';
import { rankRescueOptions } from '../core/rescue-optimizer';
import type { BatchThermalState, ColdDepot } from '../core/types';

const sampleDepots: ColdDepot[] = [
  {
    id: 'depot-lagos-b',
    name: 'Lagos PharmaVault B',
    region: 'West Africa',
    tempBand: '2–8°C',
    capacityPallets: 20,
    freePallets: 6,
    etaMins: 45,
    rerouteCostUsd: 8500,
    ownerTeamHint: 'Lagos Cold-Chain Ops',
  },
  {
    id: 'depot-ikeja',
    name: 'Ikeja CryoHub',
    region: 'West Africa',
    tempBand: '2–8°C',
    capacityPallets: 14,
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
    capacityPallets: 30,
    freePallets: 10,
    etaMins: 140,
    rerouteCostUsd: 11000,
    ownerTeamHint: 'Ghana Depot Team',
  },
];

function makeState(overrides: Partial<BatchThermalState>): BatchThermalState {
  return {
    batchCode: 'VX-904',
    drugClass: 'insulin_2_8c',
    cumulativeMktC: 7.4,
    sopMaxMktC: 8.0,
    safeMinC: 2.0,
    safeMaxC: 8.0,
    latestTempC: 11.4,
    latestLegMktC: 11.4,
    totalDurationMins: 700,
    budgetBurnedPct: 81.6,
    remainingBudgetPct: 18.4,
    spoilageCountdownMins: 110,
    singleExcursionLooksSafe: true,
    cumulativeBreached: false,
    freezeDamaged: false,
    riskLevel: 'CRITICAL',
    legBreakdowns: [],
    ...overrides,
  };
}

describe('rescue-optimizer: ROI ranking & feasibility', () => {
  it('ranks fastest feasible high-ROI depot reroute #1 before spoilage countdown', () => {
    const options = rankRescueOptions({
      batchCode: 'VX-904',
      doses: 40000,
      valueUsd: 1840000,
      thermalState: makeState({ spoilageCountdownMins: 110 }),
      depots: sampleDepots,
    });

    expect(options).toHaveLength(3);
    expect(options[0].rank).toBe(1);
    expect(options[0].decision).toBe('REROUTE');
    expect(options[0].feasible).toBe(true);
    expect(options[0].dosesSaved).toBe(40000);
    expect(options[0].netRoiUsd).toBeGreaterThan(1800000);
  });

  it('prefers higher net ROI when two depots both beat spoilage countdown', () => {
    const options = rankRescueOptions({
      batchCode: 'VX-904',
      doses: 40000,
      valueUsd: 1840000,
      thermalState: makeState({ spoilageCountdownMins: 110 }),
      depots: sampleDepots,
    });
    // Ikeja (80m < 110m, cost 6200) has higher net ROI than Lagos PharmaVault B (45m < 110m, cost 8500)
    expect(options[0].depotId).toBe('depot-ikeja');
    expect(options[1].depotId).toBe('depot-lagos-b');
  });

  it('excludes depots whose ETA exceeds spoilage countdown from feasible reroutes', () => {
    const options = rankRescueOptions({
      batchCode: 'VX-904',
      doses: 40000,
      valueUsd: 1840000,
      thermalState: makeState({ spoilageCountdownMins: 60 }),
      depots: sampleDepots,
    });
    // Only Lagos PharmaVault B (45m < 60m) is feasible among depots; Quarantine & Destroy follow
    expect(options[0].depotId).toBe('depot-lagos-b');
    expect(options[0].marginBeforeSpoilageMins).toBe(15);
    expect(options[1].decision).toBe('QUARANTINE');
    expect(options[2].decision).toBe('DESTROY');
    expect(options.filter((o) => o.decision === 'REROUTE')).toHaveLength(1);
  });

  it('orders tie-breaking depots by faster ETA when net ROI is identical', () => {
    const d1: ColdDepot = { ...sampleDepots[0], id: 'd-slow', etaMins: 50, rerouteCostUsd: 5000 };
    const d2: ColdDepot = { ...sampleDepots[0], id: 'd-fast', etaMins: 20, rerouteCostUsd: 5000 };
    const options = rankRescueOptions({
      batchCode: 'VX-904',
      doses: 40000,
      valueUsd: 1840000,
      thermalState: makeState({ spoilageCountdownMins: 120 }),
      depots: [d1, d2],
    });
    expect(options[0].depotId).toBe('d-fast');
    expect(options[1].depotId).toBe('d-slow');
  });

  it('sets positive net ROI on Quarantine when batch is unbreached and high value', () => {
    const options = rankRescueOptions({
      batchCode: 'MR-208',
      doses: 12000,
      valueUsd: 3200000,
      thermalState: makeState({
        batchCode: 'MR-208',
        remainingBudgetPct: 31,
        spoilageCountdownMins: 200,
      }),
      depots: [],
    });
    expect(options[0].decision).toBe('QUARANTINE');
    expect(options[0].dosesSaved).toBe(6000);
    expect(options[0].netRoiUsd).toBe(1600000 - 4500);
  });

  it('marks depot infeasible when freePallets is 0', () => {
    const fullDepot: ColdDepot = { ...sampleDepots[0], freePallets: 0 };
    const options = rankRescueOptions({
      batchCode: 'VX-904',
      doses: 40000,
      valueUsd: 1840000,
      thermalState: makeState({ spoilageCountdownMins: 60 }),
      depots: [fullDepot],
    });
    expect(options[0].decision).not.toBe('REROUTE');
  });

  it('ranks DESTROY #1 when batch is already cumulativeBreached', () => {
    const options = rankRescueOptions({
      batchCode: 'VC-511',
      doses: 8500,
      valueUsd: 420000,
      thermalState: makeState({
        batchCode: 'VC-511',
        cumulativeMktC: 10.6,
        remainingBudgetPct: 0,
        spoilageCountdownMins: 0,
        cumulativeBreached: true,
        riskLevel: 'BREACHED',
      }),
      depots: sampleDepots,
    });
    expect(options[0].decision).toBe('DESTROY');
    expect(options[0].feasible).toBe(true);
    expect(options[0].dosesSaved).toBe(0);
    expect(options.slice(1).every((o) => !o.feasible)).toBe(true);
  });

  it('handles empty depots array gracefully by returning Quarantine and Destroy', () => {
    const options = rankRescueOptions({
      batchCode: 'VX-904',
      doses: 40000,
      valueUsd: 1840000,
      thermalState: makeState({ spoilageCountdownMins: 200 }),
      depots: [],
    });
    expect(options).toHaveLength(2);
    expect(options.map((o) => o.decision)).toEqual(['QUARANTINE', 'DESTROY']);
  });

  it('computes null marginBeforeSpoilageMins when temperature is currently stable', () => {
    const options = rankRescueOptions({
      batchCode: 'BL-772',
      doses: 25000,
      valueUsd: 2100000,
      thermalState: makeState({
        latestTempC: 5.0,
        remainingBudgetPct: 94,
        spoilageCountdownMins: null,
        riskLevel: 'HEALTHY',
      }),
      depots: sampleDepots,
    });
    expect(options[0].feasible).toBe(true);
    expect(options[0].marginBeforeSpoilageMins).toBeNull();
  });

  it('marks Quarantine infeasible when freezeDamaged even if MKT looks low', () => {
    const options = rankRescueOptions({
      batchCode: 'FRZ-1',
      doses: 5000,
      valueUsd: 250000,
      thermalState: makeState({
        cumulativeMktC: 3.0,
        freezeDamaged: true,
        cumulativeBreached: true,
        remainingBudgetPct: 0,
        riskLevel: 'BREACHED',
      }),
      depots: sampleDepots,
    });
    expect(options[0].decision).toBe('DESTROY');
    const quarantine = options.find((o) => o.decision === 'QUARANTINE');
    expect(quarantine?.feasible ?? false).toBe(false);
  });
});
