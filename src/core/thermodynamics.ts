import type {
  BatchThermalState,
  DrugClass,
  DrugStabilityProfile,
  LegThermalBreakdown,
  RiskLevel,
  TelemetryReadingInput,
  TransitLegInput,
} from './types';

export const GAS_CONSTANT_KJ_MOL_K = 8.314472e-3;
export const DEFAULT_ACTIVATION_ENERGY_KJ_MOL = 83.14472;
export const KELVIN_OFFSET = 273.15;

export const DRUG_STABILITY_PROFILES: Record<DrugClass, DrugStabilityProfile> = {
  insulin_2_8c: {
    drugClass: 'insulin_2_8c',
    displayName: 'Insulin Glargine (2–8°C)',
    safeMinC: 2.0,
    safeMaxC: 8.0,
    sopMaxMktC: 8.0,
    activationEnergyKjMol: DEFAULT_ACTIVATION_ENERGY_KJ_MOL,
    maxEquivalentExcursionHours: 8.2,
    freezeDamageBelowC: 0.0,
    sopCode: 'SOP-COLD-104',
    sopSection: 'Section 4.2',
    sopRuleText:
      'Insulin Glargine batches must maintain 2.0°C–8.0°C with cumulative USP <1079> MKT <= 8.0°C and > 0% remaining thermal budget; any excursion below 0.0°C triggers mandatory rejection.',
  },
  mrna_ultra_cold: {
    drugClass: 'mrna_ultra_cold',
    displayName: 'mRNA Oncology Therapy (-80°C to -60°C)',
    safeMinC: -80.0,
    safeMaxC: -60.0,
    sopMaxMktC: -60.0,
    activationEnergyKjMol: DEFAULT_ACTIVATION_ENERGY_KJ_MOL,
    maxEquivalentExcursionHours: 6.0,
    freezeDamageBelowC: null,
    sopCode: 'SOP-COLD-208',
    sopSection: 'Section 3.1',
    sopRuleText:
      'Ultra-cold mRNA biologics must stay between -80.0°C and -60.0°C with cumulative MKT <= -60.0°C and positive stability margin.',
  },
  mab_biologic_2_8c: {
    drugClass: 'mab_biologic_2_8c',
    displayName: 'Monoclonal Antibody (2–8°C)',
    safeMinC: 2.0,
    safeMaxC: 8.0,
    sopMaxMktC: 8.0,
    activationEnergyKjMol: DEFAULT_ACTIVATION_ENERGY_KJ_MOL,
    maxEquivalentExcursionHours: 10.0,
    freezeDamageBelowC: 0.0,
    sopCode: 'SOP-COLD-301',
    sopSection: 'Section 5.0',
    sopRuleText:
      'Monoclonal antibodies require 2.0°C–8.0°C storage; cumulative MKT <= 8.0°C and zero freeze events.',
  },
  pediatric_vaccine_2_8c: {
    drugClass: 'pediatric_vaccine_2_8c',
    displayName: 'Pediatric Conjugate Vaccine (2–8°C)',
    safeMinC: 2.0,
    safeMaxC: 8.0,
    sopMaxMktC: 8.0,
    activationEnergyKjMol: DEFAULT_ACTIVATION_ENERGY_KJ_MOL,
    maxEquivalentExcursionHours: 6.5,
    freezeDamageBelowC: 0.0,
    sopCode: 'SOP-COLD-511',
    sopSection: 'Section 2.4',
    sopRuleText:
      'Pediatric vaccines are both heat- and freeze-sensitive; cumulative MKT > 8.0°C or remaining budget <= 0% mandates quarantine/destruction.',
  },
};

export interface TemperatureSegment {
  tempC: number;
  durationMins: number;
}

export function getDrugProfile(drugClass: DrugClass): DrugStabilityProfile {
  return DRUG_STABILITY_PROFILES[drugClass];
}

export function celsiusToKelvin(tempC: number): number {
  return tempC + KELVIN_OFFSET;
}

export function kelvinToCelsius(tempK: number): number {
  return tempK - KELVIN_OFFSET;
}

/**
 * Computes USP <1079> duration-weighted Arrhenius Mean Kinetic Temperature (MKT) in Celsius.
 * Uses log-sum-exp normalization to prevent floating-point underflow at ultra-cold temperatures.
 */
export function calculateArrheniusMktC(
  segments: readonly TemperatureSegment[],
  activationEnergyKjMol: number = DEFAULT_ACTIVATION_ENERGY_KJ_MOL,
): number {
  const validSegments = segments.filter(
    (seg) => Number.isFinite(seg.tempC) && Number.isFinite(seg.durationMins) && seg.durationMins > 0,
  );
  if (validSegments.length === 0) {
    throw new Error('At least one positive-duration temperature segment is required to compute MKT.');
  }

  const deltaHOverR = activationEnergyKjMol / GAS_CONSTANT_KJ_MOL_K;
  let totalDuration = 0;
  const exponents: number[] = [];

  for (const seg of validSegments) {
    const tempK = celsiusToKelvin(seg.tempC);
    if (tempK <= 0) {
      throw new Error(`Invalid temperature below absolute zero: ${seg.tempC}°C`);
    }
    totalDuration += seg.durationMins;
    exponents.push(-deltaHOverR / tempK);
  }

  let maxExponent = -Infinity;
  for (const exp of exponents) {
    if (exp > maxExponent) {
      maxExponent = exp;
    }
  }

  let weightedShiftedSum = 0;
  for (let i = 0; i < validSegments.length; i += 1) {
    const seg = validSegments[i];
    const shifted = Math.exp(exponents[i] - maxExponent);
    weightedShiftedSum += (seg.durationMins / totalDuration) * shifted;
  }

  const avgLogExp = maxExponent + Math.log(weightedShiftedSum);
  const mktKelvin = deltaHOverR / -avgLogExp;
  return Number(kelvinToCelsius(mktKelvin).toFixed(4));
}

/**
 * Arrhenius acceleration factor relative to the profile's safeMaxC reference ceiling.
 */
export function calculateArrheniusAcceleration(
  tempC: number,
  profile: DrugStabilityProfile,
): number {
  if (tempC <= profile.safeMaxC) {
    return 0;
  }
  const deltaHOverR = profile.activationEnergyKjMol / GAS_CONSTANT_KJ_MOL_K;
  const refK = celsiusToKelvin(profile.safeMaxC);
  const actualK = celsiusToKelvin(tempC);
  const exponent = deltaHOverR * (1 / refK - 1 / actualK);
  return Math.exp(exponent);
}

/**
 * Calculates percentage of lifetime thermal stability budget burned by one segment.
 */
export function calculateSegmentBurnPct(
  tempC: number,
  durationMins: number,
  profile: DrugStabilityProfile,
): number {
  if (durationMins <= 0) {
    return 0;
  }
  if (profile.freezeDamageBelowC !== null && tempC < profile.freezeDamageBelowC) {
    return 100;
  }
  if (tempC <= profile.safeMaxC) {
    return 0;
  }
  const acceleration = calculateArrheniusAcceleration(tempC, profile);
  const durationHours = durationMins / 60;
  const rawBurnPct = (durationHours * acceleration / profile.maxEquivalentExcursionHours) * 100;
  return Number(Math.min(100, Math.max(0, rawBurnPct)).toFixed(4));
}

export function computeSpoilageCountdownMins(
  latestTempC: number,
  remainingBudgetPct: number,
  profile: DrugStabilityProfile,
): number | null {
  if (remainingBudgetPct <= 0) {
    return 0;
  }
  if (profile.freezeDamageBelowC !== null && latestTempC < profile.freezeDamageBelowC) {
    return 0;
  }
  if (latestTempC <= profile.safeMaxC) {
    return null;
  }
  const acceleration = calculateArrheniusAcceleration(latestTempC, profile);
  const burnPctPerMinute = (acceleration / (profile.maxEquivalentExcursionHours * 60)) * 100;
  if (burnPctPerMinute <= 0) {
    return null;
  }
  return Math.max(0, Math.round(remainingBudgetPct / burnPctPerMinute));
}

function classifyRiskLevel(
  remainingBudgetPct: number,
  cumulativeBreached: boolean,
): RiskLevel {
  if (cumulativeBreached || remainingBudgetPct <= 0) {
    return 'BREACHED';
  }
  if (remainingBudgetPct <= 25) {
    return 'CRITICAL';
  }
  if (remainingBudgetPct <= 60) {
    return 'WARNING';
  }
  return 'HEALTHY';
}

/**
 * Evaluates full cumulative thermal stability across all historical transit legs and live telemetry events.
 */
export function calculateBatchThermalState(
  batchCode: string,
  profile: DrugStabilityProfile,
  legs: readonly TransitLegInput[],
  events: readonly TelemetryReadingInput[],
): BatchThermalState {
  const sortedLegs = [...legs].sort((a, b) => a.legNumber - b.legNumber);
  const allSegments: TemperatureSegment[] = [];
  const legBreakdowns: LegThermalBreakdown[] = [];

  let cumulativeBurn = 0;
  let freezeDamaged = false;

  for (const leg of sortedLegs) {
    const legSegments: TemperatureSegment[] = [];
    // If leg has peak > avg and positive duration, split 80% avg / 20% peak for realistic Arrhenius weighting
    if (leg.durationMins > 0) {
      if (leg.peakTempC > leg.avgTempC) {
        const avgMins = leg.durationMins * 0.8;
        const peakMins = leg.durationMins * 0.2;
        legSegments.push({ tempC: leg.avgTempC, durationMins: avgMins });
        legSegments.push({ tempC: leg.peakTempC, durationMins: peakMins });
      } else {
        legSegments.push({ tempC: leg.avgTempC, durationMins: leg.durationMins });
      }
    }

    let legBurn = 0;
    for (const seg of legSegments) {
      allSegments.push(seg);
      if (profile.freezeDamageBelowC !== null && seg.tempC < profile.freezeDamageBelowC) {
        freezeDamaged = true;
      }
      legBurn += calculateSegmentBurnPct(seg.tempC, seg.durationMins, profile);
    }

    cumulativeBurn = Math.min(100, cumulativeBurn + legBurn);
    const legMktC =
      legSegments.length > 0
        ? calculateArrheniusMktC(legSegments, profile.activationEnergyKjMol)
        : profile.safeMinC;

    legBreakdowns.push({
      legNumber: leg.legNumber,
      hubName: leg.hubName,
      carrier: leg.carrier,
      durationMins: leg.durationMins,
      avgTempC: leg.avgTempC,
      peakTempC: leg.peakTempC,
      legMktC,
      budgetBurnedPct: Number(legBurn.toFixed(2)),
      cumulativeBudgetAfterPct: Number(Math.max(0, 100 - cumulativeBurn).toFixed(2)),
    });
  }

  const sortedEvents = [...events].sort((a, b) =>
    a.recordedAtIso.localeCompare(b.recordedAtIso),
  );
  const eventSegments: TemperatureSegment[] = [];
  let eventBurn = 0;

  for (const ev of sortedEvents) {
    const duration = ev.durationMins > 0 ? ev.durationMins : 15;
    const seg: TemperatureSegment = { tempC: ev.tempC, durationMins: duration };
    allSegments.push(seg);
    eventSegments.push(seg);
    if (profile.freezeDamageBelowC !== null && ev.tempC < profile.freezeDamageBelowC) {
      freezeDamaged = true;
    }
    eventBurn += calculateSegmentBurnPct(ev.tempC, duration, profile);
  }

  if (sortedEvents.length > 0) {
    cumulativeBurn = Math.min(100, cumulativeBurn + eventBurn);
    const eventMkt = calculateArrheniusMktC(eventSegments, profile.activationEnergyKjMol);
    const eventDuration = sortedEvents.reduce((sum, ev) => sum + (ev.durationMins > 0 ? ev.durationMins : 15), 0);
    let peakEventTemp = sortedEvents[0].tempC;
    for (let i = 1; i < sortedEvents.length; i += 1) {
      if (sortedEvents[i].tempC > peakEventTemp) {
        peakEventTemp = sortedEvents[i].tempC;
      }
    }
    const avgEventTemp =
      sortedEvents.reduce((sum, ev) => sum + ev.tempC, 0) / sortedEvents.length;
    const latestEvent = sortedEvents[sortedEvents.length - 1];

    legBreakdowns.push({
      legNumber: (sortedLegs[sortedLegs.length - 1]?.legNumber ?? 0) + 1,
      hubName: latestEvent.location || 'Live Telemetry Excursion',
      carrier: latestEvent.sensorId,
      durationMins: eventDuration,
      avgTempC: Number(avgEventTemp.toFixed(2)),
      peakTempC: peakEventTemp,
      legMktC: eventMkt,
      budgetBurnedPct: Number(eventBurn.toFixed(2)),
      cumulativeBudgetAfterPct: Number(Math.max(0, 100 - cumulativeBurn).toFixed(2)),
    });
  }

  const cumulativeMktC =
    allSegments.length > 0
      ? calculateArrheniusMktC(allSegments, profile.activationEnergyKjMol)
      : (profile.safeMinC + profile.safeMaxC) / 2;

  const totalDurationMins = allSegments.reduce((sum, seg) => sum + seg.durationMins, 0);
  const budgetBurnedPct = Number(Math.min(100, cumulativeBurn).toFixed(2));
  const remainingBudgetPct = Number(Math.max(0, 100 - budgetBurnedPct).toFixed(2));

  const latestLeg = legBreakdowns[legBreakdowns.length - 1];
  const latestTempC =
    sortedEvents.length > 0
      ? sortedEvents[sortedEvents.length - 1].tempC
      : sortedLegs.length > 0
        ? sortedLegs[sortedLegs.length - 1].peakTempC
        : (profile.safeMinC + profile.safeMaxC) / 2;

  const latestLegMktC = latestLeg ? latestLeg.legMktC : cumulativeMktC;
  const latestBurnPct = latestLeg ? latestLeg.budgetBurnedPct : 0;

  const cumulativeBreached =
    freezeDamaged || remainingBudgetPct <= 0 || cumulativeMktC > profile.sopMaxMktC;

  // "Isolated AI Trap": the most recent leg/event on its own burned < 50% of total allowance,
  // yet cumulative multi-leg history puts the batch into CRITICAL or BREACHED state.
  const singleExcursionLooksSafe =
    legBreakdowns.length > 1 &&
    latestBurnPct < 50 &&
    (cumulativeBreached || remainingBudgetPct <= 25);

  const spoilageCountdownMins = computeSpoilageCountdownMins(
    latestTempC,
    remainingBudgetPct,
    profile,
  );

  return {
    batchCode,
    drugClass: profile.drugClass,
    cumulativeMktC,
    sopMaxMktC: profile.sopMaxMktC,
    safeMinC: profile.safeMinC,
    safeMaxC: profile.safeMaxC,
    latestTempC,
    latestLegMktC,
    totalDurationMins: Math.round(totalDurationMins),
    budgetBurnedPct,
    remainingBudgetPct,
    spoilageCountdownMins,
    singleExcursionLooksSafe,
    cumulativeBreached,
    freezeDamaged,
    riskLevel: classifyRiskLevel(remainingBudgetPct, cumulativeBreached),
    legBreakdowns,
  };
}

/**
 * Simulates an additional transit/customs delay on top of existing legs & telemetry.
 */
export function simulateDelayImpact(
  batchCode: string,
  profile: DrugStabilityProfile,
  legs: readonly TransitLegInput[],
  events: readonly TelemetryReadingInput[],
  delayHours: number,
  tempC?: number,
  precomputedCurrent?: BatchThermalState,
): BatchThermalState {
  if (!Number.isFinite(delayHours) || delayHours < 0) {
    throw new Error('delayHours must be a non-negative finite number.');
  }
  const current =
    precomputedCurrent ?? calculateBatchThermalState(batchCode, profile, legs, events);
  if (delayHours === 0) {
    return current;
  }

  const simulatedTemp = tempC !== undefined && Number.isFinite(tempC) ? tempC : current.latestTempC;
  const syntheticEvent: TelemetryReadingInput = {
    id: `sim-delay-${Date.now()}`,
    sensorId: 'DELAY-SIMULATOR',
    tempC: simulatedTemp,
    ambientC: simulatedTemp,
    durationMins: delayHours * 60,
    recordedAtIso: new Date().toISOString(),
    location: 'Simulated Customs / Tarmac Hold',
  };

  return calculateBatchThermalState(batchCode, profile, legs, [...events, syntheticEvent]);
}
