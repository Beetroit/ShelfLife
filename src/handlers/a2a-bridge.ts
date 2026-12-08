import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { invokeRemote, webTrigger, type WebTriggerRequest, type WebTriggerResponse } from '@forge/api';
import { rankRescueOptions } from '../core/rescue-optimizer';
import { calculateBatchThermalState, getDrugProfile } from '../core/thermodynamics';
import {
  getBatchBundleByCodeOrIssue,
  getSetting,
  listAllBatchBundles,
  listAllDispositionsChronological,
  listColdDepots,
  setSetting,
} from '../db/repository';
import { evaluateReleaseGateFromData } from '../services/release-gate';
import { getConnectedStakeholders } from '../services/teamwork-graph';

const MAX_BRIDGE_BODY_BYTES = 32_768;
const A2A_SECRET_KEY = 'a2a_bridge_secret';

export async function ensureA2aBridgeSecret(): Promise<string> {
  const existing = (await getSetting(A2A_SECRET_KEY))?.trim();
  if (existing && existing.length >= 16) {
    return existing;
  }
  const generated = randomBytes(24).toString('hex');
  await setSetting(A2A_SECRET_KEY, generated);
  return generated;
}

export async function registerA2aBridgeWithRemote(): Promise<boolean> {
  try {
    const [bridgeUrl, bridgeSecret] = await Promise.all([
      webTrigger.getUrl('a2a-bridge-wt'),
      ensureA2aBridgeSecret(),
    ]);
    if (!bridgeUrl) return false;
    const res = await invokeRemote('shelflife-agent', {
      path: '/a2a/register-bridge',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bridgeUrl, bridgeSecret }),
    });
    return res.ok;
  } catch (err: unknown) {
    console.warn('A2A remote bridge registration skipped:', err);
    return false;
  }
}

function getHeaderCaseInsensitive(
  headers: Record<string, string[]> | undefined,
  name: string,
): string | undefined {
  if (!headers) return undefined;
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target && v.length > 0) {
      return v[0];
    }
  }
  return undefined;
}

function safeSecretMatches(provided: string | undefined, expected: string): boolean {
  if (!provided) return false;
  const a = createHash('sha256').update(provided, 'utf8').digest();
  const b = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(a, b);
}

function extractCandidateTarget(text: string): string | null {
  const batchMatch = text.match(/\b(VX-\d+|MR-\d+|VC-\d+|BL-\d+)\b/i);
  if (batchMatch) return batchMatch[1].toUpperCase();
  const issueMatch = text.match(/\b([A-Z][A-Z0-9]{1,9}-\d+)\b/);
  if (issueMatch) return issueMatch[1].toUpperCase();
  return null;
}

export async function handleA2aBridgeWebtrigger(
  request: WebTriggerRequest,
): Promise<WebTriggerResponse> {
  if (request.method !== 'POST') {
    return {
      statusCode: 405,
      headers: { 'Content-Type': ['application/json'] },
      body: JSON.stringify({ ok: false, error: 'Use POST.' }),
    };
  }

  const envSecret = process.env.SHELFLIFE_A2A_SECRET?.trim() || '';
  const installSecret = (await getSetting(A2A_SECRET_KEY))?.trim() || '';
  const validSecrets = [envSecret, installSecret].filter((s) => s.length > 0);
  if (validSecrets.length === 0) {
    return {
      statusCode: 503,
      headers: { 'Content-Type': ['application/json'] },
      body: JSON.stringify({ ok: false, error: 'Bridge secret is not configured.' }),
    };
  }

  const headerVal = getHeaderCaseInsensitive(request.headers, 'x-shelflife-secret')?.trim();
  if (!validSecrets.some((secret) => safeSecretMatches(headerVal, secret))) {
    return {
      statusCode: 401,
      headers: { 'Content-Type': ['application/json'] },
      body: JSON.stringify({ ok: false, error: 'Unauthorized bridge caller.' }),
    };
  }

  const rawBody = request.body ?? '';
  if (Buffer.byteLength(rawBody, 'utf8') > MAX_BRIDGE_BODY_BYTES) {
    return {
      statusCode: 413,
      headers: { 'Content-Type': ['application/json'] },
      body: JSON.stringify({ ok: false, error: 'Payload too large.' }),
    };
  }

  try {
    const payload = JSON.parse(rawBody || '{}') as {
      target?: string;
      messageText?: string;
    };

    const explicitTarget =
      payload.target?.trim() ||
      (payload.messageText ? extractCandidateTarget(payload.messageText) : null);

    const depots = await listColdDepots();

    if (explicitTarget) {
      const bundle = await getBatchBundleByCodeOrIssue(explicitTarget);
      if (bundle) {
        const profile = getDrugProfile(bundle.batch.drugClass);
        const thermalState = calculateBatchThermalState(
          bundle.batch.batchCode,
          profile,
          bundle.legs,
          bundle.events,
        );
        const [allDispositions, stakeholders] = await Promise.all([
          listAllDispositionsChronological(),
          getConnectedStakeholders({
            sopPageId: bundle.batch.sopPageId,
            jiraIssueKey: bundle.batch.jiraIssueKey,
            drugClass: bundle.batch.drugClass,
            useAsUser: false,
          }),
        ]);
        const releaseGate = evaluateReleaseGateFromData(
          bundle,
          bundle.batch.batchCode,
          allDispositions,
        );
        const rescueOptions = rankRescueOptions({
          batchCode: bundle.batch.batchCode,
          doses: bundle.batch.doses,
          valueUsd: bundle.batch.valueUsd,
          thermalState,
          depots,
        });

        return {
          statusCode: 200,
          headers: { 'Content-Type': ['application/json'] },
          body: JSON.stringify({
            ok: true,
            mode: 'SINGLE_BATCH',
            batch: bundle.batch,
            thermalState,
            releaseGate,
            stakeholders,
            rescueOptions,
          }),
        };
      }
    }

    const bundles = await listAllBatchBundles();
    const summaries = bundles.map(({ batch, legs, events }) => {
      const profile = getDrugProfile(batch.drugClass);
      const thermalState = calculateBatchThermalState(batch.batchCode, profile, legs, events);
      const rescueOptions = rankRescueOptions({
        batchCode: batch.batchCode,
        doses: batch.doses,
        valueUsd: batch.valueUsd,
        thermalState,
        depots,
      });
      return {
        batch,
        thermalState,
        topRescue: rescueOptions[0] ?? null,
      };
    });

    return {
      statusCode: 200,
      headers: { 'Content-Type': ['application/json'] },
      body: JSON.stringify({
        ok: true,
        mode: 'CORRIDOR_SUMMARY',
        targetSearched: explicitTarget,
        batches: summaries,
      }),
    };
  } catch (err: unknown) {
    console.error('A2A bridge error:', err);
    return {
      statusCode: 400,
      headers: { 'Content-Type': ['application/json'] },
      body: JSON.stringify({
        ok: false,
        error: 'Invalid bridge request.',
      }),
    };
  }
}
