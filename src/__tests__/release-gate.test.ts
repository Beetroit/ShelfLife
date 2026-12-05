import { describe, expect, it, vi } from 'vitest';
import { isReleaseTransitionStatus } from '../handlers/workflow-validator';
import { handleTelemetryWebtrigger } from '../handlers/webtrigger';

vi.mock('../db/repository', () => ({
  getBatchBundleByCodeOrIssue: vi.fn(async () => null),
  listAllDispositionsChronological: vi.fn(async () => []),
  insertTelemetryEventIdempotent: vi.fn(async () => ({ inserted: true })),
  updateBatchStatusAndIssue: vi.fn(async () => undefined),
  getSetting: vi.fn(async () => null),
  setSetting: vi.fn(async () => undefined),
  listAllBatchBundles: vi.fn(async () => []),
  listColdDepots: vi.fn(async () => []),
}));

describe('workflow-validator & webtrigger guards', () => {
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

  it('rejects non-POST methods with 405 and includes CORS headers', async () => {
    const res = await handleTelemetryWebtrigger({
      method: 'GET',
      headers: {},
      queryParameters: {},
      path: '/',
      body: '',
    });
    expect(res.statusCode).toBe(405);
    expect(res.headers?.['Access-Control-Allow-Origin']).toEqual(['*']);
  });

  it('rejects missing tempC payload with 400', async () => {
    const res = await handleTelemetryWebtrigger({
      method: 'POST',
      headers: {},
      queryParameters: {},
      path: '/',
      body: JSON.stringify({ batchCode: 'VX-904' }),
    });
    expect(res.statusCode).toBe(400);
  });

  it('returns 404 when batchCode is unknown', async () => {
    const res = await handleTelemetryWebtrigger({
      method: 'POST',
      headers: {},
      queryParameters: {},
      path: '/',
      body: JSON.stringify({ batchCode: 'NO-SUCH-BATCH', tempC: 11.4 }),
    });
    expect(res.statusCode).toBe(404);
  });
});
