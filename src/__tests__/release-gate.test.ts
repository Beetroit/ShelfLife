import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleA2aBridgeWebtrigger } from '../handlers/a2a-bridge';
import { isReleaseTransitionStatus } from '../handlers/workflow-validator';
import { handleTelemetryWebtrigger, ingestTelemetryEvent } from '../handlers/webtrigger';
import { evaluateReleaseGate } from '../services/release-gate';
import type { WebTriggerRequest } from '@forge/api';
import type { LedgerDispositionRecord } from '../core/types';
import type { BatchBundle } from '../db/repository';

const mockGetBatchBundle = vi.fn(async (): Promise<BatchBundle | null> => null);
const mockListDispositions = vi.fn(async (): Promise<LedgerDispositionRecord[]> => []);
const mockInsertTelemetry = vi.fn(async () => ({ inserted: true }));
const mockUpdateBatchStatus = vi.fn(async () => undefined);
const mockGetSetting = vi.fn(async (_key: string): Promise<string | null> => null);
const mockSetSetting = vi.fn(async (_key: string, _val: string) => undefined);

vi.mock('../db/repository', () => ({
  getBatchBundleByCodeOrIssue: () => mockGetBatchBundle(),
  listAllDispositionsChronological: () => mockListDispositions(),
  insertTelemetryEventIdempotent: () => mockInsertTelemetry(),
  updateBatchStatusAndIssue: () => mockUpdateBatchStatus(),
  getSetting: (key: string) => mockGetSetting(key),
  getSettings: vi.fn(async () => ({})),
  setSetting: (key: string, val: string) => mockSetSetting(key, val),
  setSettings: vi.fn(async () => undefined),
  listAllBatchBundles: vi.fn(async () => []),
  listColdDepots: vi.fn(async () => []),
}));

describe('workflow-validator, release-gate & webtrigger guards', () => {
  const prevTelemetrySecret = process.env.SHELFLIFE_TELEMETRY_SECRET;
  const prevA2aSecret = process.env.SHELFLIFE_A2A_SECRET;

  beforeEach(() => {
    process.env.SHELFLIFE_TELEMETRY_SECRET = 'test-telemetry-secret';
    process.env.SHELFLIFE_A2A_SECRET = 'test-a2a-secret';
    mockGetBatchBundle.mockResolvedValue(null);
    mockListDispositions.mockResolvedValue([]);
  });

  afterEach(() => {
    if (prevTelemetrySecret === undefined) delete process.env.SHELFLIFE_TELEMETRY_SECRET;
    else process.env.SHELFLIFE_TELEMETRY_SECRET = prevTelemetrySecret;
    if (prevA2aSecret === undefined) delete process.env.SHELFLIFE_A2A_SECRET;
    else process.env.SHELFLIFE_A2A_SECRET = prevA2aSecret;
  });

  it.each(['Done', 'Released', 'Release', 'Shipped', 'Completed', 'Closed'])(
    'identifies "%s" as a release transition status',
    (status) => {
      expect(isReleaseTransitionStatus(status)).toBe(true);
    },
  );

  it.each(['In Progress', 'To Do', 'Quarantine', 'QA Review', null, undefined, ''])(
    'does not treat "%s" as a release transition status',
    (status) => {
      expect(isReleaseTransitionStatus(status)).toBe(false);
    },
  );

  it('handles OPTIONS preflight with allowlisted CORS origin (not wildcard)', async () => {
    const res = await handleTelemetryWebtrigger({
      method: 'OPTIONS' as WebTriggerRequest['method'],
      headers: {},
      queryParameters: {},
      path: '/',
      body: '',
    });
    expect(res.statusCode).toBe(204);
    expect(res.headers?.['Access-Control-Allow-Origin']).toEqual(['https://shelflife.ckellz.dev']);
  });

  it('rejects non-POST methods with 405 and allowlisted CORS headers', async () => {
    const res = await handleTelemetryWebtrigger({
      method: 'GET',
      headers: {},
      queryParameters: {},
      path: '/',
      body: '',
    });
    expect(res.statusCode).toBe(405);
    expect(res.headers?.['Access-Control-Allow-Origin']).toEqual(['https://shelflife.ckellz.dev']);
  });

  it('fails closed with 503 when telemetry secret is not configured', async () => {
    delete process.env.SHELFLIFE_TELEMETRY_SECRET;
    const res = await handleTelemetryWebtrigger({
      method: 'POST',
      headers: { 'content-type': ['application/json'] },
      queryParameters: {},
      path: '/',
      body: JSON.stringify({ batchCode: 'VX-904', tempC: 11.4 }),
    });
    expect(res.statusCode).toBe(503);
  });

  it('blocks simple-request text/plain CSRF attempts with 415', async () => {
    const res = await handleTelemetryWebtrigger({
      method: 'POST',
      headers: {
        'content-type': ['text/plain'],
        'x-shelflife-secret': ['test-telemetry-secret'],
      },
      queryParameters: {},
      path: '/',
      body: JSON.stringify({ batchCode: 'VX-904', tempC: 11.4 }),
    });
    expect(res.statusCode).toBe(415);
  });

  it('rejects unauthenticated telemetry POST with 401', async () => {
    const res = await handleTelemetryWebtrigger({
      method: 'POST',
      headers: {
        'content-type': ['application/json'],
        'x-shelflife-secret': ['wrong-secret'],
      },
      queryParameters: {},
      path: '/',
      body: JSON.stringify({ batchCode: 'VX-904', tempC: 11.4 }),
    });
    expect(res.statusCode).toBe(401);
  });

  it('accepts valid HMAC-SHA256 telemetry signature and returns 404 for unknown batch', async () => {
    const body = JSON.stringify({ batchCode: 'NO-SUCH-BATCH', tempC: 11.4 });
    const ts = Math.floor(Date.now() / 1000);
    const sig = createHmac('sha256', 'test-telemetry-secret')
      .update(`${ts}.${body}`, 'utf8')
      .digest('hex');

    const res = await handleTelemetryWebtrigger({
      method: 'POST',
      headers: {
        'content-type': ['application/json'],
        'x-shelflife-signature': [`t=${ts},v1=${sig}`],
      },
      queryParameters: {},
      path: '/',
      body,
    });
    expect(res.statusCode).toBe(404);
  });

  it('rejects missing tempC payload with 400 when authenticated', async () => {
    const res = await handleTelemetryWebtrigger({
      method: 'POST',
      headers: {
        'content-type': ['application/json'],
        'x-shelflife-secret': ['test-telemetry-secret'],
      },
      queryParameters: {},
      path: '/',
      body: JSON.stringify({ batchCode: 'VX-904' }),
    });
    expect(res.statusCode).toBe(400);
  });

  it('fails closed on A2A bridge when SHELFLIFE_A2A_SECRET is unset or wrong', async () => {
    delete process.env.SHELFLIFE_A2A_SECRET;
    const unconfigured = await handleA2aBridgeWebtrigger({
      method: 'POST',
      headers: {},
      queryParameters: {},
      path: '/',
      body: '{}',
    });
    expect(unconfigured.statusCode).toBe(503);

    process.env.SHELFLIFE_A2A_SECRET = 'test-a2a-secret';
    const unauthorized = await handleA2aBridgeWebtrigger({
      method: 'POST',
      headers: { 'X-SHELFLIFE-SECRET': ['wrong'] },
      queryParameters: {},
      path: '/',
      body: '{}',
    });
    expect(unauthorized.statusCode).toBe(401);
  });

  it('blocks release gate when latest disposition is QUARANTINE', async () => {
    const quarantinedRecord = {
      id: 'disp-q-1',
      batchId: 'batch-1',
      decision: 'QUARANTINE' as const,
      mktC: 5.0,
      remainingBudgetPct: 70,
      qpAccountId: 'acct-qp-1',
      qpDisplayName: 'Dr. Amaka Okafor',
      rationale: 'Hold for potency assay',
      sopCitation: 'SOP-COLD-104 Section 4.2',
      sopPageId: 'sop-104',
      sopPageVersion: 1,
      prevHash: '0'.repeat(64),
      recordHash: '',
      timestampIso: '2026-12-06T10:00:00.000Z',
    };
    const { createDispositionHash } = await import('../core/ledger');
    quarantinedRecord.recordHash = createDispositionHash(quarantinedRecord);

    mockGetBatchBundle.mockResolvedValue({
      batch: {
        id: 'batch-1',
        batchCode: 'VX-904',
        productName: 'Insulin Glargine',
        drugClass: 'insulin_2_8c',
        doses: 1000,
        valueUsd: 50000,
        jiraIssueKey: 'COLD-1',
        sopPageId: 'sop-104',
        sopPageVersion: 1,
        originHub: 'FRA',
        destHub: 'LOS',
        status: 'QUARANTINED',
        createdAt: '2026-12-06T09:00:00.000Z',
      },
      legs: [
        {
          legNumber: 1,
          hubName: 'FRA',
          carrier: 'LH',
          avgTempC: 5.0,
          peakTempC: 5.5,
          durationMins: 120,
          startedAtIso: '2026-12-06T09:00:00.000Z',
          endedAtIso: '2026-12-06T11:00:00.000Z',
        },
      ],
      events: [],
      dispositions: [quarantinedRecord],
    });
    mockListDispositions.mockResolvedValue([quarantinedRecord]);

    const gate = await evaluateReleaseGate('VX-904');
    expect(gate.allowed).toBe(false);
    expect(gate.failedChecks.some((c) => c.includes('QUARANTINE'))).toBe(true);
  });

  it('short-circuits downstream writes when telemetry event is deduplicated', async () => {
    mockUpdateBatchStatus.mockClear();
    mockInsertTelemetry.mockResolvedValueOnce({ inserted: false });
    mockGetBatchBundle.mockResolvedValue({
      batch: {
        id: 'batch-1',
        batchCode: 'VX-904',
        productName: 'Insulin Glargine',
        drugClass: 'insulin_2_8c',
        doses: 1000,
        valueUsd: 50000,
        jiraIssueKey: 'COLD-1',
        sopPageId: 'sop-104',
        sopPageVersion: 1,
        originHub: 'FRA',
        destHub: 'LOS',
        status: 'ACTIVE_TRANSIT',
        createdAt: '2026-12-06T09:00:00.000Z',
      },
      legs: [
        {
          legNumber: 1,
          hubName: 'FRA',
          carrier: 'LH',
          avgTempC: 5.0,
          peakTempC: 5.5,
          durationMins: 120,
          startedAtIso: '2026-12-06T09:00:00.000Z',
          endedAtIso: '2026-12-06T11:00:00.000Z',
        },
      ],
      events: [],
      dispositions: [],
    });

    const res = await ingestTelemetryEvent({
      batchCode: 'VX-904',
      tempC: 11.4,
      eventId: 'dup-ev-1',
    });
    expect(res.deduplicated).toBe(true);
    expect(res.twgSynced).toBe(0);
    expect(mockUpdateBatchStatus).not.toHaveBeenCalled();
  });

  it('authenticates telemetry webtrigger against per-installation DB secret when env secret is unset', async () => {
    delete process.env.SHELFLIFE_TELEMETRY_SECRET;
    mockGetSetting.mockImplementation(async (key: string) =>
      key === 'telemetry_ingest_secret' ? 'install-secret-value-123456' : null,
    );

    const res = await handleTelemetryWebtrigger({
      method: 'POST',
      headers: {
        'content-type': ['application/json'],
        'x-shelflife-secret': ['install-secret-value-123456'],
      },
      queryParameters: {},
      path: '/',
      body: JSON.stringify({ batchCode: 'NO-SUCH-BATCH', tempC: 11.4 }),
    });
    expect(res.statusCode).toBe(404);
  });

  it('handles graph:connector action=DELETED and ValidateConnectionResponse shape', async () => {
    const { handleConnectorOnConnectionChange, handleConnectorValidateConnection } = await import(
      '../handlers/connector'
    );
    mockSetSetting.mockClear();

    const validation = await handleConnectorValidateConnection({
      configProperties: { corridorLabel: 'FRA -> LOS' },
    });
    expect(validation).toEqual({
      success: true,
      message: 'ShelfLife Teamwork Graph connector validated.',
    });

    await handleConnectorOnConnectionChange({
      action: 'DELETED',
      connectionId: 'conn-123',
    });
    expect(mockSetSetting).toHaveBeenCalledWith('twg_connection_id', '');
  });

  it('parses Confluence SOP MKT ceiling and applies blast radius only to 2-8C batches', async () => {
    const { parseSopMaxMktCeilingC } = await import('../services/jira-confluence');
    const { applySopCeilingOverrideToSnapshot } = await import('../services/sop-sync');

    const parsed = parseSopMaxMktCeilingC(
      '<p>Maximum permitted cumulative MKT is <strong>6.5°C</strong> across all legs.</p>',
    );
    expect(parsed).toBe(6.5);

    const updated = applySopCeilingOverrideToSnapshot(
      {
        pageId: '101',
        isDirectSopPage: true,
        sopMaxMktCeilingC: 8.0,
        totalBatches: 2,
        totalDoses: 52000,
        totalValueUsd: 5040000,
        updatedAtIso: '2026-12-08T00:00:00Z',
        batches: [
          {
            batch: {
              id: 'b1',
              batchCode: 'VX-904',
              productName: 'Insulin',
              drugClass: 'insulin_2_8c',
              doses: 40000,
              valueUsd: 1840000,
              jiraIssueKey: 'CLSD-6',
              sopPageId: '101',
              sopPageVersion: 1,
              originHub: 'FRA',
              destHub: 'LOS',
              status: 'ACTIVE_TRANSIT',
              createdAt: '2026-12-08T00:00:00Z',
            },
            thermalState: {
              batchCode: 'VX-904',
              drugClass: 'insulin_2_8c',
              cumulativeMktC: 7.2,
              sopMaxMktC: 8.0,
              safeMinC: 2.0,
              safeMaxC: 8.0,
              latestTempC: 11.4,
              latestLegMktC: 11.4,
              totalDurationMins: 755,
              budgetBurnedPct: 80,
              remainingBudgetPct: 20,
              spoilageCountdownMins: 65,
              singleExcursionLooksSafe: true,
              cumulativeBreached: false,
              freezeDamaged: false,
              riskLevel: 'CRITICAL',
              legBreakdowns: [],
            },
          },
          {
            batch: {
              id: 'b2',
              batchCode: 'MR-208',
              productName: 'mRNA',
              drugClass: 'mrna_ultra_cold',
              doses: 12000,
              valueUsd: 3200000,
              jiraIssueKey: null,
              sopPageId: '101',
              sopPageVersion: 1,
              originHub: 'ZRH',
              destHub: 'NBO',
              status: 'ACTIVE_TRANSIT',
              createdAt: '2026-12-08T00:00:00Z',
            },
            thermalState: {
              batchCode: 'MR-208',
              drugClass: 'mrna_ultra_cold',
              cumulativeMktC: -62.0,
              sopMaxMktC: -60.0,
              safeMinC: -80.0,
              safeMaxC: -60.0,
              latestTempC: -65.0,
              latestLegMktC: -65.0,
              totalDurationMins: 530,
              budgetBurnedPct: 40,
              remainingBudgetPct: 60,
              spoilageCountdownMins: null,
              singleExcursionLooksSafe: false,
              cumulativeBreached: false,
              freezeDamaged: false,
              riskLevel: 'WARNING',
              legBreakdowns: [],
            },
          },
        ],
      },
      6.5,
    );

    expect(updated.batches[0].thermalState.cumulativeBreached).toBe(true);
    expect(updated.batches[0].thermalState.riskLevel).toBe('BREACHED');
    expect(updated.batches[1].thermalState.sopMaxMktC).toBe(-60.0);
    expect(updated.batches[1].thermalState.cumulativeBreached).toBe(false);
  });
});
