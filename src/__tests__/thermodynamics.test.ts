import { describe, expect, it } from 'vitest';
import {
  calculateArrheniusAcceleration,
  calculateArrheniusMktC,
  calculateBatchThermalState,
  calculateSegmentBurnPct,
  celsiusToKelvin,
  computeSpoilageCountdownMins,
  DRUG_STABILITY_PROFILES,
  getDrugProfile,
  kelvinToCelsius,
  simulateDelayImpact,
} from '../core/thermodynamics';
import type { DrugClass, TelemetryReadingInput, TransitLegInput } from '../core/types';

describe('thermodynamics: USP <1079> Arrhenius MKT', () => {
  it('converts Celsius to Kelvin and back accurately', () => {
    expect(celsiusToKelvin(0)).toBeCloseTo(273.15, 5);
    expect(kelvinToCelsius(273.15)).toBeCloseTo(0, 5);
    expect(kelvinToCelsius(celsiusToKelvin(5.4))).toBeCloseTo(5.4, 5);
  });

  it('returns exact temperature when all segments have identical temperature', () => {
    const mkt = calculateArrheniusMktC([
      { tempC: 5.0, durationMins: 120 },
      { tempC: 5.0, durationMins: 240 },
    ]);
    expect(mkt).toBeCloseTo(5.0, 3);
  });

  it('weights high-temperature excursions exponentially above arithmetic mean', () => {
    const mkt = calculateArrheniusMktC([
      { tempC: 2.0, durationMins: 600 },
      { tempC: 25.0, durationMins: 60 },
    ]);
    const arithmeticMean = (2 * 600 + 25 * 60) / 660;
    expect(mkt).toBeGreaterThan(arithmeticMean);
    expect(mkt).toBeGreaterThan(7.5);
  });

  it('handles ultra-cold mRNA (-80°C to -60°C) without floating-point underflow', () => {
    const mkt = calculateArrheniusMktC([
      { tempC: -72, durationMins: 480 },
      { tempC: -55, durationMins: 45 },
    ]);
    expect(Number.isFinite(mkt)).toBe(true);
    expect(mkt).toBeGreaterThan(-72);
    expect(mkt).toBeLessThan(-55);
  });

  it('ignores zero-duration segments when positive segments exist', () => {
    const mkt = calculateArrheniusMktC([
      { tempC: 90, durationMins: 0 },
      { tempC: 4.5, durationMins: 60 },
    ]);
    expect(mkt).toBeCloseTo(4.5, 3);
  });

  it('throws when no positive-duration valid segments are provided', () => {
    expect(() => calculateArrheniusMktC([])).toThrow();
    expect(() => calculateArrheniusMktC([{ tempC: 5, durationMins: 0 }])).toThrow();
    expect(() =>
      calculateArrheniusMktC([{ tempC: Number.NaN, durationMins: 60 }]),
    ).toThrow();
  });

  it('throws for temperatures at or below absolute zero', () => {
    expect(() =>
      calculateArrheniusMktC([{ tempC: -273.15, durationMins: 30 }]),
    ).toThrow();
  });

  it.each<DrugClass>([
    'insulin_2_8c',
    'mrna_ultra_cold',
    'mab_biologic_2_8c',
    'pediatric_vaccine_2_8c',
  ])('provides valid stability profile for %s', (drugClass) => {
    const profile = getDrugProfile(drugClass);
    expect(profile.safeMinC).toBeLessThan(profile.safeMaxC);
    expect(profile.sopMaxMktC).toBeGreaterThanOrEqual(profile.safeMinC);
    expect(profile.maxEquivalentExcursionHours).toBeGreaterThan(0);
  });
});

describe('thermodynamics: acceleration, burn & spoilage countdown', () => {
  const insulin = DRUG_STABILITY_PROFILES.insulin_2_8c;

  it('returns 0 acceleration and 0% burn within safe 2–8°C band', () => {
    expect(calculateArrheniusAcceleration(2.0, insulin)).toBe(0);
    expect(calculateArrheniusAcceleration(5.5, insulin)).toBe(0);
    expect(calculateArrheniusAcceleration(8.0, insulin)).toBe(0);
    expect(calculateSegmentBurnPct(5.0, 600, insulin)).toBe(0);
  });

  it('increases Arrhenius acceleration monotonically above safeMaxC', () => {
    const a9 = calculateArrheniusAcceleration(9.0, insulin);
    const a11 = calculateArrheniusAcceleration(11.4, insulin);
    const a18 = calculateArrheniusAcceleration(18.0, insulin);
    expect(a9).toBeGreaterThan(1);
    expect(a11).toBeGreaterThan(a9);
    expect(a18).toBeGreaterThan(a11);
  });

  it('burns 100% immediately on freeze excursion below 0°C for 2–8°C biologics', () => {
    expect(calculateSegmentBurnPct(-0.5, 10, insulin)).toBe(100);
    expect(computeSpoilageCountdownMins(-1.0, 80, insulin)).toBe(0);
  });

  it('does not flag freeze damage for ultra-cold mRNA at -75°C', () => {
    const mrna = DRUG_STABILITY_PROFILES.mrna_ultra_cold;
    expect(calculateSegmentBurnPct(-75, 120, mrna)).toBe(0);
    expect(computeSpoilageCountdownMins(-70, 50, mrna)).toBeNull();
  });

  it('returns null spoilage countdown when currently inside safe band with positive budget', () => {
    expect(computeSpoilageCountdownMins(5.0, 45, insulin)).toBeNull();
  });

  it('returns 0 spoilage countdown when remaining budget is <= 0', () => {
    expect(computeSpoilageCountdownMins(11.4, 0, insulin)).toBe(0);
  });

  it('computes finite positive spoilage countdown during active heat excursion', () => {
    const mins = computeSpoilageCountdownMins(11.4, 25, insulin);
    expect(mins).not.toBeNull();
    expect(mins ?? 0).toBeGreaterThan(0);
  });
});

describe('thermodynamics: multi-leg cumulative batch forensics', () => {
  const insulin = DRUG_STABILITY_PROFILES.insulin_2_8c;

  it('evaluates healthy control batch cleanly', () => {
    const legs: TransitLegInput[] = [
      {
        legNumber: 1,
        hubName: 'Brussels',
        carrier: 'CryoAir',
        avgTempC: 4.5,
        peakTempC: 5.8,
        durationMins: 360,
        startedAtIso: '2026-12-03T06:00:00Z',
        endedAtIso: '2026-12-03T12:00:00Z',
      },
    ];
    const state = calculateBatchThermalState('BL-772', insulin, legs, []);
    expect(state.remainingBudgetPct).toBe(100);
    expect(state.cumulativeBreached).toBe(false);
    expect(state.singleExcursionLooksSafe).toBe(false);
    expect(state.riskLevel).toBe('HEALTHY');
    expect(state.spoilageCountdownMins).toBeNull();
  });

  it('catches the Isolated AI Trap when Leg 1 burned prior budget and Leg 3 adds a smaller spike', () => {
    const legs: TransitLegInput[] = [
      {
        legNumber: 1,
        hubName: 'Frankfurt Apron',
        carrier: 'Lufthansa Cargo',
        avgTempC: 10.6,
        peakTempC: 11.8,
        durationMins: 260,
        startedAtIso: '2026-12-02T08:00:00Z',
        endedAtIso: '2026-12-02T12:20:00Z',
      },
      {
        legNumber: 2,
        hubName: 'Air Transit FRA->LOS',
        carrier: 'Lufthansa Cargo',
        avgTempC: 4.8,
        peakTempC: 5.4,
        durationMins: 390,
        startedAtIso: '2026-12-02T13:00:00Z',
        endedAtIso: '2026-12-02T19:30:00Z',
      },
    ];
    const events: TelemetryReadingInput[] = [
      {
        id: 'ev-1',
        sensorId: 'REEFER-R42',
        tempC: 11.4,
        ambientC: 38.0,
        durationMins: 60,
        recordedAtIso: '2026-12-05T19:00:00Z',
        location: 'Lagos Tarmac',
      },
    ];

    const state = calculateBatchThermalState('VX-904', insulin, legs, events);
    expect(state.legBreakdowns).toHaveLength(3);
    expect(state.legBreakdowns[0].budgetBurnedPct).toBeGreaterThan(50);
    expect(state.legBreakdowns[1].budgetBurnedPct).toBe(0);
    expect(state.legBreakdowns[2].budgetBurnedPct).toBeLessThan(50);
    expect(state.remainingBudgetPct).toBeLessThan(25);
    expect(state.singleExcursionLooksSafe).toBe(true);
    expect(['CRITICAL', 'BREACHED']).toContain(state.riskLevel);
  });

  it('marks batch BREACHED when cumulative MKT exceeds SOP ceiling even if budget > 0', () => {
    const legs: TransitLegInput[] = [
      {
        legNumber: 1,
        hubName: 'Mumbai',
        carrier: 'AirFreight',
        avgTempC: 13.0,
        peakTempC: 13.0,
        durationMins: 120,
        startedAtIso: '2026-12-04T00:00:00Z',
        endedAtIso: '2026-12-04T02:00:00Z',
      },
    ];
    const state = calculateBatchThermalState('VC-511', insulin, legs, []);
    expect(state.cumulativeMktC).toBeGreaterThan(insulin.sopMaxMktC);
    expect(state.cumulativeBreached).toBe(true);
    expect(state.riskLevel).toBe('BREACHED');
  });

  it('sorts out-of-order transit legs by legNumber', () => {
    const legs: TransitLegInput[] = [
      {
        legNumber: 2,
        hubName: 'Second',
        carrier: 'C2',
        avgTempC: 5.0,
        peakTempC: 5.5,
        durationMins: 60,
        startedAtIso: '2026-12-04T02:00:00Z',
        endedAtIso: '2026-12-04T03:00:00Z',
      },
      {
        legNumber: 1,
        hubName: 'First',
        carrier: 'C1',
        avgTempC: 4.0,
        peakTempC: 4.5,
        durationMins: 60,
        startedAtIso: '2026-12-04T00:00:00Z',
        endedAtIso: '2026-12-04T01:00:00Z',
      },
    ];
    const state = calculateBatchThermalState('SORT-1', insulin, legs, []);
    expect(state.legBreakdowns[0].hubName).toBe('First');
    expect(state.legBreakdowns[1].hubName).toBe('Second');
  });

  it('detects freeze breach across telemetry events', () => {
    const events: TelemetryReadingInput[] = [
      {
        id: 'ev-freeze',
        sensorId: 'S-1',
        tempC: -1.5,
        ambientC: -5,
        durationMins: 15,
        recordedAtIso: '2026-12-05T10:00:00Z',
        location: 'Cold Room',
      },
    ];
    const state = calculateBatchThermalState('FRZ-1', insulin, [], events);
    expect(state.freezeDamaged).toBe(true);
    expect(state.cumulativeBreached).toBe(true);
    expect(state.remainingBudgetPct).toBe(0);
    expect(state.riskLevel).toBe('BREACHED');
  });

  it('handles zero legs and zero events safely', () => {
    const state = calculateBatchThermalState('EMPTY-1', insulin, [], []);
    expect(state.remainingBudgetPct).toBe(100);
    expect(state.cumulativeBreached).toBe(false);
    expect(state.legBreakdowns).toHaveLength(0);
  });

  it('simulates additional delay hours accurately', () => {
    const legs: TransitLegInput[] = [
      {
        legNumber: 1,
        hubName: 'Frankfurt',
        carrier: 'Air',
        avgTempC: 9.5,
        peakTempC: 10.0,
        durationMins: 240,
        startedAtIso: '2026-12-04T00:00:00Z',
        endedAtIso: '2026-12-04T04:00:00Z',
      },
    ];
    const base = simulateDelayImpact('VX-904', insulin, legs, [], 0);
    const delayed = simulateDelayImpact('VX-904', insulin, legs, [], 4, 11.4);
    expect(delayed.remainingBudgetPct).toBeLessThan(base.remainingBudgetPct);
    expect(delayed.totalDurationMins).toBe(base.totalDurationMins + 240);
  });

  it('throws on negative delayHours in simulateDelayImpact', () => {
    expect(() => simulateDelayImpact('VX-904', insulin, [], [], -1)).toThrow();
  });

  it('classifies WARNING tier between 26% and 60% remaining budget', () => {
    const legs: TransitLegInput[] = [
      {
        legNumber: 1,
        hubName: 'Zurich',
        carrier: 'Swiss',
        avgTempC: 11.0,
        peakTempC: 11.0,
        durationMins: 180,
        startedAtIso: '2026-12-04T00:00:00Z',
        endedAtIso: '2026-12-04T03:00:00Z',
      },
      {
        legNumber: 2,
        hubName: 'Cruising',
        carrier: 'Swiss',
        avgTempC: 3.5,
        peakTempC: 4.0,
        durationMins: 600,
        startedAtIso: '2026-12-04T03:00:00Z',
        endedAtIso: '2026-12-04T13:00:00Z',
      },
    ];
    const state = calculateBatchThermalState('WARN-1', insulin, legs, []);
    expect(state.remainingBudgetPct).toBeGreaterThan(25);
    expect(state.remainingBudgetPct).toBeLessThanOrEqual(60);
    expect(state.cumulativeMktC).toBeLessThanOrEqual(8.0);
    expect(state.riskLevel).toBe('WARNING');
  });

  it('handles equal avgTempC and peakTempC without splitting segments', () => {
    const legs: TransitLegInput[] = [
      {
        legNumber: 1,
        hubName: 'Direct',
        carrier: 'ColdAir',
        avgTempC: 10.0,
        peakTempC: 10.0,
        durationMins: 120,
        startedAtIso: '2026-12-04T00:00:00Z',
        endedAtIso: '2026-12-04T02:00:00Z',
      },
    ];
    const state = calculateBatchThermalState('EQ-1', insulin, legs, []);
    expect(state.legBreakdowns[0].legMktC).toBeCloseTo(10.0, 2);
    expect(state.cumulativeBreached).toBe(true);
  });

  it('uses latestTempC as default delay temperature when tempC is omitted', () => {
    const events: TelemetryReadingInput[] = [
      {
        id: 'e1',
        sensorId: 'R42',
        tempC: 11.4,
        ambientC: 38,
        durationMins: 30,
        recordedAtIso: '2026-12-05T12:00:00Z',
        location: 'Tarmac',
      },
    ];
    const delayed = simulateDelayImpact('VX-904', insulin, [], events, 2);
    expect(delayed.latestTempC).toBe(11.4);
    expect(delayed.totalDurationMins).toBe(150);
  });

  it('caps cumulative burned budget at 100% and remaining budget at 0%', () => {
    const legs: TransitLegInput[] = [
      {
        legNumber: 1,
        hubName: 'HotApron',
        carrier: 'Air',
        avgTempC: 35.0,
        peakTempC: 40.0,
        durationMins: 600,
        startedAtIso: '2026-12-04T00:00:00Z',
        endedAtIso: '2026-12-04T10:00:00Z',
      },
    ];
    const state = calculateBatchThermalState('HOT-1', insulin, legs, []);
    expect(state.budgetBurnedPct).toBe(100);
    expect(state.remainingBudgetPct).toBe(0);
    expect(state.spoilageCountdownMins).toBe(0);
  });

  it('calculates ultra-cold mRNA excursion above -60°C accurately', () => {
    const mrna = DRUG_STABILITY_PROFILES.mrna_ultra_cold;
    const legs: TransitLegInput[] = [
      {
        legNumber: 1,
        hubName: 'Zurich',
        carrier: 'CryoJet',
        avgTempC: -50.0,
        peakTempC: -48.0,
        durationMins: 120,
        startedAtIso: '2026-12-04T00:00:00Z',
        endedAtIso: '2026-12-04T02:00:00Z',
      },
    ];
    const state = calculateBatchThermalState('MR-208', mrna, legs, []);
    expect(state.cumulativeMktC).toBeGreaterThan(-60.0);
    expect(state.cumulativeBreached).toBe(true);
    expect(state.freezeDamaged).toBe(false);
  });

  it('keeps demo VX-904 in rescuable CRITICAL state after +11.4C 35m tarmac excursion', () => {
    const legs: TransitLegInput[] = [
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
        hubName: 'Air Transit FRA -> LOS',
        carrier: 'Lufthansa Cargo',
        avgTempC: 4.5,
        peakTempC: 5.0,
        durationMins: 480,
        startedAtIso: '2026-12-02T11:30:00.000Z',
        endedAtIso: '2026-12-02T19:30:00.000Z',
      },
    ];
    const events: TelemetryReadingInput[] = [
      {
        id: 'ev-demo',
        sensorId: 'REEFER-R42',
        tempC: 11.4,
        ambientC: 38.0,
        durationMins: 35,
        recordedAtIso: '2026-12-05T20:00:00.000Z',
        location: 'Lagos Airport Tarmac',
      },
    ];
    const state = calculateBatchThermalState('VX-904', insulin, legs, events);
    expect(state.cumulativeMktC).toBeLessThanOrEqual(8.0);
    expect(state.cumulativeBreached).toBe(false);
    expect(state.riskLevel).toBe('CRITICAL');
    expect(state.singleExcursionLooksSafe).toBe(true);
    expect(state.spoilageCountdownMins ?? 0).toBeGreaterThan(45);
  });

  it('preserves per-event resolution in legBreakdowns and supports live SOP MKT ceiling overrides', () => {
    const legs: TransitLegInput[] = [
      {
        legNumber: 1,
        hubName: 'Frankfurt Apron',
        carrier: 'AeroCryo Freight',
        avgTempC: 9.0,
        peakTempC: 9.5,
        durationMins: 180,
        startedAtIso: '2026-12-02T07:00:00.000Z',
        endedAtIso: '2026-12-02T10:00:00.000Z',
      },
    ];
    const events: TelemetryReadingInput[] = [
      {
        id: 'ev-1',
        sensorId: 'REEFER-R42',
        tempC: 5.0,
        ambientC: 30,
        durationMins: 30,
        recordedAtIso: '2026-12-05T10:00:00.000Z',
        location: 'Gate A',
      },
      {
        id: 'ev-2',
        sensorId: 'REEFER-R42',
        tempC: 10.5,
        ambientC: 36,
        durationMins: 30,
        recordedAtIso: '2026-12-05T11:00:00.000Z',
        location: 'Gate B',
      },
    ];

    const defaultState = calculateBatchThermalState('VX-904', insulin, legs, events);
    expect(defaultState.legBreakdowns).toHaveLength(3);
    expect(defaultState.legBreakdowns[1].hubName).toBe('Gate A');
    expect(defaultState.legBreakdowns[2].hubName).toBe('Gate B');

    const tightened = calculateBatchThermalState('VX-904', insulin, legs, events, 6.0);
    expect(tightened.sopMaxMktC).toBe(6.0);
    expect(tightened.cumulativeBreached).toBe(true);
    expect(tightened.riskLevel).toBe('BREACHED');
  });
});
