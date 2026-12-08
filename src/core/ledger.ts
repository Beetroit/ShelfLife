import { createHash } from 'node:crypto';
import type {
  DispositionHashPayload,
  LedgerDispositionRecord,
  LedgerVerificationResult,
} from './types';

export const GENESIS_HASH = '0'.repeat(64);

/**
 * Generates a deterministic SHA-256 hash over a disposition payload chained to prevHash.
 */
export function createDispositionHash(payload: DispositionHashPayload): string {
  const canonical = JSON.stringify([
    'v2',
    payload.prevHash,
    payload.batchId,
    payload.mktC.toFixed(4),
    payload.remainingBudgetPct.toFixed(4),
    payload.decision,
    payload.qpAccountId,
    payload.qpDisplayName,
    payload.rationale,
    payload.sopCitation,
    payload.sopPageId,
    payload.sopPageVersion,
    payload.timestampIso,
  ]);

  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/**
 * Reconstructs canonical hash-chain order by walking prevHash -> recordHash links from GENESIS_HASH.
 * Prevents millisecond timestamp / non-monotonic ID ties from falsely breaking verification.
 */
export function orderDispositionsByChain(
  records: readonly LedgerDispositionRecord[],
): LedgerDispositionRecord[] {
  if (records.length <= 1) {
    return [...records];
  }

  const byPrev = new Map<string, LedgerDispositionRecord[]>();
  for (const rec of records) {
    const bucket = byPrev.get(rec.prevHash) ?? [];
    bucket.push(rec);
    byPrev.set(rec.prevHash, bucket);
  }
  for (const bucket of byPrev.values()) {
    bucket.sort(
      (a, b) =>
        (a.chainSeq ?? Number.MAX_SAFE_INTEGER) - (b.chainSeq ?? Number.MAX_SAFE_INTEGER) ||
        a.timestampIso.localeCompare(b.timestampIso) ||
        a.id.localeCompare(b.id),
    );
  }

  const ordered: LedgerDispositionRecord[] = [];
  const visited = new Set<string>();
  let cursor = GENESIS_HASH;

  while (ordered.length < records.length) {
    const candidates = byPrev.get(cursor);
    const next = candidates?.find((item) => !visited.has(item.id));
    if (!next) {
      break;
    }
    ordered.push(next);
    visited.add(next.id);
    cursor = next.recordHash;
  }

  if (ordered.length < records.length) {
    const remaining = records
      .filter((r) => !visited.has(r.id))
      .sort(
        (a, b) =>
          (a.chainSeq ?? Number.MAX_SAFE_INTEGER) - (b.chainSeq ?? Number.MAX_SAFE_INTEGER) ||
          a.timestampIso.localeCompare(b.timestampIso) ||
          a.id.localeCompare(b.id),
      );
    ordered.push(...remaining);
  }

  return ordered;
}

/**
 * Verifies sequential prevHash linkage and SHA-256 recordHash integrity across an ordered disposition ledger.
 */
export function verifyLedgerChain(
  records: readonly LedgerDispositionRecord[],
): LedgerVerificationResult {
  if (records.length === 0) {
    return { valid: true, checkedCount: 0, brokenIndex: null, reason: null };
  }

  let expectedPrevHash = GENESIS_HASH;
  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i];
    if (rec.prevHash !== expectedPrevHash) {
      return {
        valid: false,
        checkedCount: i + 1,
        brokenIndex: i,
        reason: `Chain break at index ${i} (${rec.id}): expected prevHash ${expectedPrevHash}, got ${rec.prevHash}.`,
      };
    }

    const recomputed = createDispositionHash({
      prevHash: rec.prevHash,
      batchId: rec.batchId,
      mktC: rec.mktC,
      remainingBudgetPct: rec.remainingBudgetPct,
      decision: rec.decision,
      qpAccountId: rec.qpAccountId,
      qpDisplayName: rec.qpDisplayName,
      rationale: rec.rationale,
      sopCitation: rec.sopCitation,
      sopPageId: rec.sopPageId,
      sopPageVersion: rec.sopPageVersion,
      timestampIso: rec.timestampIso,
    });

    if (rec.recordHash !== recomputed) {
      return {
        valid: false,
        checkedCount: i + 1,
        brokenIndex: i,
        reason: `Hash mismatch at index ${i} (${rec.id}): record payload was modified after signing.`,
      };
    }

    expectedPrevHash = rec.recordHash;
  }

  return {
    valid: true,
    checkedCount: records.length,
    brokenIndex: null,
    reason: null,
  };
}
