import { timingSafeEqual } from 'node:crypto';
import type { WebTriggerRequest, WebTriggerResponse } from '@forge/api';
import { rankRescueOptions } from '../core/rescue-optimizer';
import { calculateBatchThermalState, getDrugProfile } from '../core/thermodynamics';
import {
  getBatchBundleByCodeOrIssue,
  listAllBatchBundles,
  listColdDepots,
} from '../db/repository';
import { evaluateReleaseGate } from '../services/release-gate';
import { getConnectedStakeholders } from '../services/teamwork-graph';

function safeSecretMatches(provided: string | undefined, expected: string): boolean {
  if (!provided) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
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

  const configuredSecret = process.env.SHELFLIFE_A2A_SECRET;
  if (configuredSecret) {
    const headerVal =
      request.headers['x-shelflife-secret']?.[0] ??
      request.headers['X-Shelflife-Secret']?.[0];
    if (!safeSecretMatches(headerVal, configuredSecret)) {
      return {
        statusCode: 401,
        headers: { 'Content-Type': ['application/json'] },
        body: JSON.stringify({ ok: false, error: 'Unauthorized bridge caller.' }),
      };
    }
  }

  try {
    const payload = JSON.parse(request.body || '{}') as {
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
        const [releaseGate, stakeholders] = await Promise.all([
          evaluateReleaseGate(bundle.batch.batchCode),
          getConnectedStakeholders({
            sopPageId: bundle.batch.sopPageId,
            jiraIssueKey: bundle.batch.jiraIssueKey,
            drugClass: bundle.batch.drugClass,
            useAsUser: false,
          }),
        ]);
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
    return {
      statusCode: 400,
      headers: { 'Content-Type': ['application/json'] },
      body: JSON.stringify({
        ok: false,
        error: err instanceof Error ? err.message : 'Bridge error',
      }),
    };
  }
}
