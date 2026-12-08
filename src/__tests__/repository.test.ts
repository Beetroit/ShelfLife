import { beforeEach, describe, expect, it, vi } from 'vitest';

const executedQueries: Array<{ query: string; params: unknown[] }> = [];
let mockQueryHandler: (query: string, params: unknown[]) => { rows: unknown[] } = () => ({
  rows: [],
});
const mockMigrationEnqueue = vi.fn();
const mockMigrationRun = vi.fn(async () => []);
let mockInstallationUri = 'ari:cloud:ecosystem::installation/tenant-a';

vi.mock('@forge/api', () => ({
  getAppContext: () => ({
    installationAri: { toString: () => mockInstallationUri },
  }),
}));

vi.mock('@forge/sql', () => ({
  migrationRunner: {
    enqueue: (...args: unknown[]) => mockMigrationEnqueue(...args),
    run: () => mockMigrationRun(),
  },
  sql: {
    prepare: (query: string) => {
      let bound: unknown[] = [];
      const stmt = {
        bindParams: (...params: unknown[]) => {
          bound = params;
          return stmt;
        },
        execute: async () => {
          executedQueries.push({ query, params: bound });
          return mockQueryHandler(query, bound);
        },
      };
      return stmt;
    },
  },
}));

import { ensureDatabaseReady } from '../db/migrations';
import { GENESIS_HASH } from '../core/ledger';
import {
  getBatchBundleByCodeOrIssue,
  getLatestDispositionTip,
  getSettings,
  insertDisposition,
  setSettings,
} from '../db/repository';

describe('repository & migrations optimizations', () => {
  beforeEach(() => {
    executedQueries.length = 0;
    mockQueryHandler = () => ({ rows: [] });
    mockMigrationEnqueue.mockClear();
    mockMigrationRun.mockClear();
    mockMigrationRun.mockResolvedValue([]);
  });

  it('enqueues migrations only once even if run() fails and retries', async () => {
    mockInstallationUri = 'ari:cloud:ecosystem::installation/retry-test';
    mockMigrationRun.mockRejectedValueOnce(new Error('transient sql error'));
    await expect(ensureDatabaseReady()).rejects.toThrow('transient sql error');
    const enqueueCountAfterFirst = mockMigrationEnqueue.mock.calls.length;
    expect(enqueueCountAfterFirst).toBeGreaterThan(0);

    mockMigrationRun.mockResolvedValueOnce([]);
    await expect(ensureDatabaseReady()).resolves.toBeUndefined();
    expect(mockMigrationEnqueue.mock.calls.length).toBe(enqueueCountAfterFirst);
  });

  it('batches getSettings into a single IN (...) query and handles empty keys', async () => {
    const empty = await getSettings([]);
    expect(empty).toEqual({});
    expect(executedQueries).toHaveLength(0);

    mockQueryHandler = () => ({
      rows: [
        { setting_key: 'sop_page_id', setting_value: '12345', updated_at: '2026-12-06T00:00:00Z' },
      ],
    });
    const res = await getSettings(['sop_page_id', 'site_base_url']);
    expect(res).toEqual({
      sop_page_id: '12345',
      site_base_url: null,
    });
    expect(executedQueries).toHaveLength(1);
    expect(executedQueries[0].query).toContain('IN (?, ?)');
  });

  it('batches setSettings into one multi-row upsert', async () => {
    await setSettings({});
    expect(executedQueries).toHaveLength(0);

    await setSettings({ a: '1', b: '2' });
    expect(executedQueries).toHaveLength(1);
    expect(executedQueries[0].query).toContain('VALUES (?, ?, ?), (?, ?, ?)');
  });

  it('uses index-friendly lookup and paginates telemetry_events past 1000 rows', async () => {
    mockQueryHandler = (query, params) => {
      if (query.includes('FROM batches WHERE')) {
        return {
          rows: [
            {
              id: 'batch-vx-904',
              batch_code: 'VX-904',
              product_name: 'Insulin',
              drug_class: 'insulin_2_8c',
              doses: 1000,
              value_usd: 50000,
              jira_issue_key: 'COLD-1',
              sop_page_id: 'sop-1',
              sop_page_version: 1,
              origin_hub: 'FRA',
              dest_hub: 'LOS',
              status: 'ACTIVE_TRANSIT',
              created_at: '2026-12-06T00:00:00Z',
            },
          ],
        };
      }
      if (query.includes('FROM telemetry_events')) {
        expect(query).not.toContain('LIMIT ?');
        expect(query).not.toContain('OFFSET ?');
        expect(params).toEqual(['batch-vx-904']);
        const match = /LIMIT\s+(\d+)\s+OFFSET\s+(\d+)/.exec(query);
        const offset = match ? Number(match[2]) : 0;
        const count = offset === 0 ? 1000 : 12;
        return {
          rows: Array.from({ length: count }, (_, idx) => ({
            id: `ev-${offset + idx}`,
            batch_id: 'batch-vx-904',
            sensor_id: 'R42',
            temp_c: 5.0,
            ambient_c: 20.0,
            duration_mins: 15,
            location: 'LOS',
            recorded_at: '2026-12-06T00:00:00Z',
            source: 'WEBHOOK',
            dedupe_key: `dk-${offset + idx}`,
          })),
        };
      }
      return { rows: [] };
    };

    const bundle = await getBatchBundleByCodeOrIssue('vx-904');
    expect(bundle).not.toBeNull();
    expect(bundle?.events).toHaveLength(1012);

    const batchLookup = executedQueries.find((q) => q.query.includes('FROM batches WHERE'));
    expect(batchLookup?.query).toBe(
      'SELECT * FROM batches WHERE batch_code = ? OR jira_issue_key = ? LIMIT 1',
    );
    expect(batchLookup?.params).toEqual(['VX-904', 'VX-904']);
  });

  it('persists chainSeq on insertDisposition and resolves nextChainSeq in getLatestDispositionTip', async () => {
    await insertDisposition({
      id: 'disp-1',
      batchId: 'batch-1',
      decision: 'REROUTE',
      mktC: 7.4,
      remainingBudgetPct: 18,
      qpAccountId: 'acct-1',
      qpDisplayName: 'QP User',
      rationale: 'Reroute to Lagos PharmaVault B',
      sopCitation: 'SOP-COLD-104 Section 4.2',
      sopPageId: '101',
      sopPageVersion: 1,
      prevHash: GENESIS_HASH,
      recordHash: 'a'.repeat(64),
      timestampIso: '2026-12-08T12:00:00.000Z',
      chainSeq: 1,
    });

    const insertCall = executedQueries.find((q) => q.query.includes('INSERT INTO dispositions'));
    expect(insertCall?.query).toContain('chain_seq');
    expect(insertCall?.params[14]).toBe(1);

    mockQueryHandler = (query) => {
      if (query.includes('FROM dispositions')) {
        return {
          rows: [
            {
              id: 'disp-1',
              batch_id: 'batch-1',
              decision: 'REROUTE',
              mkt_c: 7.4,
              remaining_budget_pct: 18,
              qp_account_id: 'acct-1',
              qp_display_name: 'QP User',
              rationale: 'Reroute',
              sop_citation: 'SOP-COLD-104 Section 4.2',
              sop_page_id: '101',
              sop_page_version: 1,
              prev_hash: GENESIS_HASH,
              record_hash: 'a'.repeat(64),
              signed_at: '2026-12-08T12:00:00.000Z',
              chain_seq: 1,
            },
          ],
        };
      }
      return { rows: [] };
    };

    const tip = await getLatestDispositionTip();
    expect(tip).toEqual({ recordHash: 'a'.repeat(64), nextChainSeq: 2 });
  });
});
