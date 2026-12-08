import { describe, expect, it } from 'vitest';
import {
  createDispositionHash,
  GENESIS_HASH,
  orderDispositionsByChain,
  verifyLedgerChain,
} from '../core/ledger';
import type { DispositionDecision, LedgerDispositionRecord } from '../core/types';

function makeRecord(
  id: string,
  prevHash: string,
  overrides: Partial<LedgerDispositionRecord> = {},
): LedgerDispositionRecord {
  const base = {
    id,
    prevHash,
    batchId: 'batch-vx-904',
    mktC: 7.42,
    remainingBudgetPct: 18.4,
    decision: 'REROUTE' as DispositionDecision,
    qpAccountId: 'qp-user-001',
    qpDisplayName: 'Dr. Amaka Okafor (QP)',
    rationale: 'Dry-ice transfer to Lagos PharmaVault B within 45m margin.',
    sopCitation: 'SOP-COLD-104 Section 4.2',
    sopPageId: 'page-104',
    sopPageVersion: 3,
    timestampIso: '2026-12-05T20:15:00.000Z',
    ...overrides,
  };

  const recordHash =
    overrides.recordHash ??
    createDispositionHash({
      prevHash: base.prevHash,
      batchId: base.batchId,
      mktC: base.mktC,
      remainingBudgetPct: base.remainingBudgetPct,
      decision: base.decision,
      qpAccountId: base.qpAccountId,
      qpDisplayName: base.qpDisplayName,
      rationale: base.rationale,
      sopCitation: base.sopCitation,
      sopPageId: base.sopPageId,
      sopPageVersion: base.sopPageVersion,
      timestampIso: base.timestampIso,
    });

  return { ...base, recordHash };
}

describe('ledger: SHA-256 disposition hash chain', () => {
  it('produces deterministic 64-char hex SHA-256 hashes', () => {
    const r1 = makeRecord('disp-1', GENESIS_HASH);
    const r2 = makeRecord('disp-1', GENESIS_HASH);
    expect(r1.recordHash).toMatch(/^[a-f0-9]{64}$/);
    expect(r1.recordHash).toBe(r2.recordHash);
  });

  it('verifies empty ledger as valid', () => {
    const res = verifyLedgerChain([]);
    expect(res).toEqual({ valid: true, checkedCount: 0, brokenIndex: null, reason: null });
  });

  it('verifies multi-record chained ledger successfully', () => {
    const r1 = makeRecord('disp-1', GENESIS_HASH);
    const r2 = makeRecord('disp-2', r1.recordHash, {
      decision: 'QUARANTINE',
      timestampIso: '2026-12-05T20:30:00.000Z',
    });
    const r3 = makeRecord('disp-3', r2.recordHash, {
      batchId: 'batch-vc-511',
      decision: 'DESTROY',
      mktC: 10.6,
      remainingBudgetPct: 0,
      timestampIso: '2026-12-05T21:00:00.000Z',
    });

    const res = verifyLedgerChain([r1, r2, r3]);
    expect(res).toEqual({ valid: true, checkedCount: 3, brokenIndex: null, reason: null });
  });

  it('detects tampering when mktC is altered after signing', () => {
    const r1 = makeRecord('disp-1', GENESIS_HASH);
    const r2 = makeRecord('disp-2', r1.recordHash);
    const tamperedR1: LedgerDispositionRecord = { ...r1, mktC: 5.0 };

    const res = verifyLedgerChain([tamperedR1, r2]);
    expect(res.valid).toBe(false);
    expect(res.brokenIndex).toBe(0);
    expect(res.reason).toContain('Hash mismatch');
  });

  it('detects tampering when decision is altered after signing', () => {
    const r1 = makeRecord('disp-1', GENESIS_HASH);
    const r2 = makeRecord('disp-2', r1.recordHash);
    const tamperedR2: LedgerDispositionRecord = { ...r2, decision: 'DESTROY' };

    const res = verifyLedgerChain([r1, tamperedR2]);
    expect(res.valid).toBe(false);
    expect(res.brokenIndex).toBe(1);
  });

  it('detects tampering when qpAccountId is spoofed', () => {
    const r1 = makeRecord('disp-1', GENESIS_HASH);
    const tampered: LedgerDispositionRecord = { ...r1, qpAccountId: 'fake-qp' };
    const res = verifyLedgerChain([tampered]);
    expect(res.valid).toBe(false);
    expect(res.brokenIndex).toBe(0);
  });

  it('detects tampering when sopPageVersion is altered', () => {
    const r1 = makeRecord('disp-1', GENESIS_HASH);
    const tampered: LedgerDispositionRecord = { ...r1, sopPageVersion: 99 };
    const res = verifyLedgerChain([tampered]);
    expect(res.valid).toBe(false);
    expect(res.brokenIndex).toBe(0);
  });

  it('detects broken prevHash when a middle record is deleted or reordered', () => {
    const r1 = makeRecord('disp-1', GENESIS_HASH);
    const r2 = makeRecord('disp-2', r1.recordHash);
    const r3 = makeRecord('disp-3', r2.recordHash);

    const res = verifyLedgerChain([r1, r3]);
    expect(res.valid).toBe(false);
    expect(res.brokenIndex).toBe(1);
    expect(res.reason).toContain('Chain break');
  });

  it('detects non-genesis prevHash on the first record', () => {
    const r1 = makeRecord('disp-1', 'f'.repeat(64));
    const res = verifyLedgerChain([r1]);
    expect(res.valid).toBe(false);
    expect(res.brokenIndex).toBe(0);
  });

  it('changes hash when remainingBudgetPct changes even by 0.01%', () => {
    const r1 = makeRecord('disp-1', GENESIS_HASH, { remainingBudgetPct: 18.4 });
    const r2 = makeRecord('disp-1', GENESIS_HASH, { remainingBudgetPct: 18.41 });
    expect(r1.recordHash).not.toBe(r2.recordHash);
  });

  it('detects tampering when timestampIso is altered after signing', () => {
    const r1 = makeRecord('disp-1', GENESIS_HASH);
    const tampered: LedgerDispositionRecord = {
      ...r1,
      timestampIso: '2026-12-05T20:15:01.000Z',
    };
    const res = verifyLedgerChain([tampered]);
    expect(res.valid).toBe(false);
    expect(res.brokenIndex).toBe(0);
  });

  it('detects tampering when rationale, qpDisplayName, or sopCitation is altered', () => {
    const r1 = makeRecord('disp-1', GENESIS_HASH);
    expect(verifyLedgerChain([{ ...r1, rationale: 'Altered rationale' }]).valid).toBe(false);
    expect(verifyLedgerChain([{ ...r1, qpDisplayName: 'Spoofed Name' }]).valid).toBe(false);
    expect(verifyLedgerChain([{ ...r1, sopCitation: 'SOP-FAKE-999' }]).valid).toBe(false);
  });

  it('prevents delimiter ambiguity when pipe characters appear in fields', () => {
    const r1 = makeRecord('disp-1', GENESIS_HASH, {
      qpAccountId: 'acct|1',
      rationale: 'foo',
    });
    const r2 = makeRecord('disp-1', GENESIS_HASH, {
      qpAccountId: 'acct',
      rationale: '1|foo',
    });
    expect(r1.recordHash).not.toBe(r2.recordHash);
  });

  it('reconstructs valid chain order when millisecond timestamps collide and UUIDs sort inversely', () => {
    const r1 = makeRecord('disp-zzzz-first', GENESIS_HASH, {
      timestampIso: '2026-12-08T12:00:00.000Z',
    });
    const r2 = makeRecord('disp-0000-second', r1.recordHash, {
      decision: 'QUARANTINE',
      timestampIso: '2026-12-08T12:00:00.000Z',
    });
    // Out-of-order array (as SQL tie-break on id ASC would return)
    const ordered = orderDispositionsByChain([r2, r1]);
    expect(ordered.map((r) => r.id)).toEqual(['disp-zzzz-first', 'disp-0000-second']);
    expect(verifyLedgerChain(ordered)).toEqual({
      valid: true,
      checkedCount: 2,
      brokenIndex: null,
      reason: null,
    });
  });
});
