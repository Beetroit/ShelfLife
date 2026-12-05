import type { ColdDepot, RescueOption, RescueOptimizerInput } from './types';

const QUARANTINE_LAB_RETEST_COST_USD = 4500;
const CONTROLLED_DESTRUCTION_COST_USD = 3200;

function evaluateDepotOption(
  input: RescueOptimizerInput,
  depot: ColdDepot,
): RescueOption {
  const { thermalState, doses, valueUsd } = input;
  const countdown = thermalState.spoilageCountdownMins;
  const hasCapacity = depot.freePallets > 0;
  const beatsCountdown = countdown === null ? true : depot.etaMins < countdown;
  const feasible = !thermalState.cumulativeBreached && hasCapacity && beatsCountdown;

  const marginBeforeSpoilageMins =
    countdown === null ? null : depot.etaMins === 0 ? countdown : countdown - depot.etaMins;

  const dosesSaved = feasible ? doses : 0;
  const estimatedValueSavedUsd = feasible ? valueUsd : 0;
  const netRoiUsd = estimatedValueSavedUsd - depot.rerouteCostUsd;

  const rationale = feasible
    ? `Emergency dry-ice transfer to ${depot.name} arrives in ${depot.etaMins}m` +
      (marginBeforeSpoilageMins !== null
        ? ` (${marginBeforeSpoilageMins}m before spoilage countdown)`
        : ' with stable thermal margin') +
      `, saving ${doses.toLocaleString('en-US')} doses ($${valueUsd.toLocaleString('en-US')}).`
    : !hasCapacity
      ? `${depot.name} has zero available cold-chain pallet capacity.`
      : thermalState.cumulativeBreached
        ? `Batch is already thermally breached (${thermalState.remainingBudgetPct}% budget remaining); reroute cannot restore stability.`
        : `${depot.name} ETA (${depot.etaMins}m) exceeds remaining spoilage window (${countdown ?? 0}m).`;

  return {
    rank: 0,
    decision: 'REROUTE',
    title: `Emergency Dry-Ice Transfer → ${depot.name}`,
    depotId: depot.id,
    depotName: depot.name,
    etaMins: depot.etaMins,
    marginBeforeSpoilageMins,
    dosesSaved,
    estimatedValueSavedUsd,
    actionCostUsd: depot.rerouteCostUsd,
    netRoiUsd,
    feasible,
    rationale,
  };
}

/**
 * Ranks rescue dispositions (Reroute to backup depots, Quarantine lab retest, Controlled destruction)
 * deterministically by feasibility, doses saved, and net dollar ROI.
 */
export function rankRescueOptions(input: RescueOptimizerInput): RescueOption[] {
  const { thermalState, doses, valueUsd, depots } = input;

  const depotOptions = depots.map((depot) => evaluateDepotOption(input, depot));

  // Borderline batches (>0% and <=35% remaining) can optionally undergo lab stability quarantine
  const quarantineFeasible =
    !thermalState.cumulativeBreached && thermalState.remainingBudgetPct > 0;
  const quarantineSavedFraction = quarantineFeasible ? 0.5 : 0;
  const quarantineDosesSaved = Math.round(doses * quarantineSavedFraction);
  const quarantineValueSaved = Math.round(valueUsd * quarantineSavedFraction);

  const quarantineOption: RescueOption = {
    rank: 0,
    decision: 'QUARANTINE',
    title: 'Quarantine & Accelerated USP Lab Stability Retest',
    depotId: null,
    depotName: null,
    etaMins: 120,
    marginBeforeSpoilageMins:
      thermalState.spoilageCountdownMins !== null
        ? thermalState.spoilageCountdownMins - 120
        : null,
    dosesSaved: quarantineDosesSaved,
    estimatedValueSavedUsd: quarantineValueSaved,
    actionCostUsd: QUARANTINE_LAB_RETEST_COST_USD,
    netRoiUsd: quarantineValueSaved - QUARANTINE_LAB_RETEST_COST_USD,
    feasible: quarantineFeasible,
    rationale: quarantineFeasible
      ? `Hold ${doses.toLocaleString('en-US')} doses under active 2–8°C quarantine while QA verifies potency assay (contingent 50% recovery expectation).`
      : 'Batch already breached SOP stability ceiling; quarantine hold cannot authorize clinical release.',
  };

  const destroyOption: RescueOption = {
    rank: 0,
    decision: 'DESTROY',
    title: 'Controlled Destruction & Replacement Dispatch',
    depotId: null,
    depotName: null,
    etaMins: null,
    marginBeforeSpoilageMins: null,
    dosesSaved: 0,
    estimatedValueSavedUsd: 0,
    actionCostUsd: CONTROLLED_DESTRUCTION_COST_USD,
    netRoiUsd: -CONTROLLED_DESTRUCTION_COST_USD,
    feasible: true,
    rationale: thermalState.cumulativeBreached
      ? `Mandatory EU GDP / FDA compliant destruction to prevent dispensing degraded doses (MKT ${thermalState.cumulativeMktC}°C, budget ${thermalState.remainingBudgetPct}%).`
      : 'Fallback compliance option if no cold transfer can reach a qualified depot in time.',
  };

  const allCandidates: RescueOption[] = [...depotOptions, quarantineOption, destroyOption];

  allCandidates.sort((a, b) => {
    if (a.feasible !== b.feasible) {
      return a.feasible ? -1 : 1;
    }
    if (thermalState.cumulativeBreached) {
      if (a.decision === 'DESTROY' && b.decision !== 'DESTROY') return -1;
      if (b.decision === 'DESTROY' && a.decision !== 'DESTROY') return 1;
    }
    if (a.dosesSaved !== b.dosesSaved) {
      return b.dosesSaved - a.dosesSaved;
    }
    if (a.netRoiUsd !== b.netRoiUsd) {
      return b.netRoiUsd - a.netRoiUsd;
    }
    return (a.etaMins ?? Number.MAX_SAFE_INTEGER) - (b.etaMins ?? Number.MAX_SAFE_INTEGER);
  });

  return allCandidates.slice(0, 3).map((opt, idx) => ({
    ...opt,
    rank: idx + 1,
  }));
}
