import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  handleCheckReleaseGate,
  handleGetBatchThermalState,
  handleRankRescueOptions,
  handleRecordQpDisposition,
  handleSimulateDelayImpact,
} from '../handlers/rovo-actions';
import type { BatchBundle } from '../db/repository';

const mockBundle: BatchBundle = {
  batch: {
    id: 'batch-vx-904',
    batchCode: 'VX-904',
    productName: 'Insulin Glargine',
    drugClass: 'insulin_2_8c',
    doses: 40000,
    valueUsd: 1840000,
    jiraIssueKey: 'COLD-1',
    sopPageId: 'sop-104',
    sopPageVersion: 2,
    originHub: 'Frankfurt',
    destHub: 'Lagos',
    status: 'ACTIVE_TRANSIT',
    createdAt: '2026-12-05T10:00:00Z',
  },
  legs: [
    {
      legNumber: 1,
      hubName: 'Frankfurt Apron',
      carrier: 'Lufthansa',
      avgTempC: 10.6,
      peakTempC: 11.4,
      durationMins: 260,
      startedAtIso: '2026-12-02T07:00:00Z',
      endedAtIso: '2026-12-02T11:20:00Z',
    },
    {
      legNumber: 2,
      hubName: 'Air Transit FRA -> LOS',
      carrier: 'Lufthansa',
      avgTempC: 4.8,
      peakTempC: 5.5,
      durationMins: 390,
      startedAtIso: '2026-12-02T12:00:00Z',
      endedAtIso: '2026-12-02T18:30:00Z',
    },
  ],
  events: [],
  dispositions: [],
};

vi.mock('../db/repository', () => ({
  getBatchBundleByCodeOrIssue: vi.fn(async (key: string) =>
    key.toUpperCase() === 'VX-904' || key.toUpperCase() === 'COLD-1'
      ? mockBundle
      : null,
  ),
  listAllBatchBundles: vi.fn(async () => [mockBundle]),
  listBatchesBySopPageId: vi.fn(async () => []),
  listColdDepots: vi.fn(async () => [
    {
      id: 'depot-lagos-b',
      name: 'Lagos PharmaVault B',
      region: 'West Africa',
      tempBand: '2–8°C',
      capacityPallets: 20,
      freePallets: 6,
      etaMins: 45,
      rerouteCostUsd: 8500,
      ownerTeamHint: 'Lagos Ops',
    },
  ]),
  listAllDispositionsChronological: vi.fn(async () => []),
  getLatestDispositionHash: vi.fn(async () => null),
  getLatestDispositionTip: vi.fn(async () => null),
  insertDisposition: vi.fn(async () => undefined),
  updateBatchStatusAndIssue: vi.fn(async () => undefined),
  getSetting: vi.fn(async () => null),
  getSettings: vi.fn(async () => ({})),
  setSetting: vi.fn(async () => undefined),
  setSettings: vi.fn(async () => undefined),
}));

const mockAssertIssueAccess = vi.fn(async (..._args: unknown[]) => undefined);
const mockAssertQpAuthorized = vi.fn(async (..._args: unknown[]) => ({
  accountId: 'acct-qp-1',
  displayName: 'Dr. Amaka Okafor',
}));

vi.mock('../services/authz', () => {
  class AuthorizationError extends Error {
    public readonly statusCode: number;
    constructor(message: string, statusCode = 403) {
      super(message);
      this.name = 'AuthorizationError';
      this.statusCode = statusCode;
    }
  }
  return {
    AuthorizationError,
    assertIssueAccess: (...args: unknown[]) => mockAssertIssueAccess(...args),
    assertQpAuthorized: (...args: unknown[]) => mockAssertQpAuthorized(...args),
  };
});

vi.mock('../services/jira-confluence', () => ({
  addJiraComment: vi.fn(async () => undefined),
  getJiraIssueSummary: vi.fn(async () => null),
  readConfluenceSopPage: vi.fn(async () => null),
}));

vi.mock('../services/teamwork-graph', async () => {
  return {
    syncBundleToTwg: vi.fn(async () => 0),
    getConnectedStakeholders: vi.fn(async () => ({
      sopTitle: 'SOP-COLD-104',
      sopSection: 'Section 4.2',
      sopRuleText: 'MKT <= 8.0°C',
      sopVersion: 1,
      sopOwnerName: 'QA Lead',
      sopOwnerAccountId: null,
      qualifiedPersons: ['Dr. Amaka Okafor'],
      depotTeams: ['Lagos Ops'],
      twgSource: 'REST_FALLBACK',
    })),
  };
});

describe('rovo-actions & MCP tools', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAssertQpAuthorized.mockResolvedValue({
      accountId: 'acct-qp-1',
      displayName: 'Dr. Amaka Okafor',
    });
  });
  it('resolves batch via Jira issue context when batchCode is omitted', async () => {
    const res = await handleGetBatchThermalState({
      context: { jira: { issueKey: 'COLD-1' } },
    });
    expect(res.ok).toBe(true);
    expect(res.batchCode).toBe('VX-904');
    expect(res.sopCitation).toBe('SOP-COLD-104 Section 4.2');
  });

  it('simulates ALL active shipments delay impact', async () => {
    const res = await handleSimulateDelayImpact({
      batchCode: 'ALL',
      delayHours: 4,
      tempC: 11.4,
    });
    expect(res.ok).toBe(true);
    const sims = res.simulations as Array<{ batchCode: string; breachesDuringDelay: boolean }>;
    expect(sims).toHaveLength(1);
    expect(sims[0].batchCode).toBe('VX-904');
    expect(sims[0].breachesDuringDelay).toBe(true);
  });

  it('ranks rescue options deterministically for VX-904', async () => {
    const res = await handleRankRescueOptions({ batchCode: 'VX-904' });
    expect(res.ok).toBe(true);
    const opts = res.rankedOptions as Array<{ decision: string }>;
    expect(opts[0].decision).toBe('REROUTE');
  });

  it('blocks release gate when QP sign-off is missing', async () => {
    const res = await handleCheckReleaseGate({ batchCode: 'VX-904' });
    expect(res.ok).toBe(true);
    expect(res.allowed).toBe(false);
  });

  it('rejects invalid disposition decision', async () => {
    const res = await handleRecordQpDisposition({
      batchCode: 'VX-904',
      decision: 'SHIP_ANYWAY',
      rationale: 'invalid',
    });
    expect(res.ok).toBe(false);
  });

  it('records valid SHA-256 QP disposition using verified caller identity', async () => {
    const res = await handleRecordQpDisposition(
      {
        batchCode: 'VX-904',
        decision: 'REROUTE',
        rationale: 'Transfer to Lagos PharmaVault B within 45m margin',
        context: { accountId: 'spoofed-attacker-id' },
      },
      { accountId: 'acct-qp-1' },
    );
    expect(res.ok).toBe(true);
    expect(res.batchCode).toBe('VX-904');
    const record = res.record as { qpAccountId: string };
    expect(record.qpAccountId).toBe('acct-qp-1');
  });

  it('rejects QP disposition when caller lacks QP authorization', async () => {
    const { AuthorizationError } = await import('../services/authz');
    mockAssertQpAuthorized.mockRejectedValueOnce(
      new AuthorizationError('Forbidden: Qualified Person (QP) authorization required.', 403),
    );
    const res = await handleRecordQpDisposition({
      batchCode: 'VX-904',
      decision: 'REROUTE',
      rationale: 'Unauthorized attempt',
    });
    expect(res.ok).toBe(false);
    expect(String(res.error)).toContain('Forbidden');
  });

  it('rejects out-of-range tempC and delayHours in simulateDelayImpact', async () => {
    const badTemp = await handleSimulateDelayImpact({
      batchCode: 'VX-904',
      delayHours: 2,
      tempC: -300,
    });
    expect(badTemp.ok).toBe(false);

    const badDelay = await handleSimulateDelayImpact({
      batchCode: 'VX-904',
      delayHours: 1000,
      tempC: 10,
    });
    expect(badDelay.ok).toBe(false);
  });
});
