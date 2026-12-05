import { randomUUID } from 'node:crypto';
import type { WebTriggerRequest, WebTriggerResponse } from '@forge/api';
import { calculateBatchThermalState, getDrugProfile } from '../core/thermodynamics';
import type { BatchThermalState } from '../core/types';
import {
  getBatchBundleByCodeOrIssue,
  insertTelemetryEventIdempotent,
  updateBatchStatusAndIssue,
} from '../db/repository';
import { addJiraComment } from '../services/jira-confluence';
import { syncConfluenceSopProperty } from '../services/sop-sync';
import { syncBundleToTwg } from '../services/teamwork-graph';

export interface TelemetryIngestionPayload {
  batchCode: string;
  sensorId?: string;
  tempC: number;
  ambientC?: number;
  durationMins?: number;
  location?: string;
  source?: string;
  eventId?: string;
}

export interface TelemetryIngestionResult {
  ok: boolean;
  deduplicated: boolean;
  batchCode: string;
  jiraIssueKey: string | null;
  twgSynced: number;
  thermalState: BatchThermalState;
}

const CORS_HEADERS: Record<string, string[]> = {
  'Content-Type': ['application/json'],
  'Access-Control-Allow-Origin': ['*'],
  'Access-Control-Allow-Methods': ['POST, OPTIONS'],
  'Access-Control-Allow-Headers': ['Content-Type'],
};

function jsonResponse(statusCode: number, body: Record<string, unknown>): WebTriggerResponse {
  return {
    statusCode,
    headers: CORS_HEADERS,
    body: JSON.stringify(body),
  };
}

/**
 * Shared telemetry ingestion pipeline used by both the external webtrigger
 * (shelflife.ckellz.dev) and the in-app Command Tower Crisis Simulator button.
 */
export async function ingestTelemetryEvent(
  payload: TelemetryIngestionPayload,
): Promise<TelemetryIngestionResult> {
  const normalizedCode = payload.batchCode.trim().toUpperCase();
  const bundle = await getBatchBundleByCodeOrIssue(normalizedCode);
  if (!bundle) {
    throw new Error(`Batch "${normalizedCode}" was not found. Seed Demo World first.`);
  }

  if (!Number.isFinite(payload.tempC) || payload.tempC < -100 || payload.tempC > 85) {
    throw new Error(`Invalid tempC reading: ${String(payload.tempC)}`);
  }

  const durationMins =
    payload.durationMins !== undefined &&
    Number.isFinite(payload.durationMins) &&
    payload.durationMins > 0
      ? Math.min(1440, Math.round(payload.durationMins))
      : 30;

  const sensorId = (payload.sensorId ?? 'REEFER-R42').trim() || 'REEFER-R42';
  const ambientC =
    payload.ambientC !== undefined && Number.isFinite(payload.ambientC)
      ? payload.ambientC
      : 38.0;
  const location = (payload.location ?? 'Lagos Tarmac Apron').trim() || 'Lagos Tarmac Apron';
  const source = (payload.source ?? 'WEBHOOK').trim() || 'WEBHOOK';
  const recordedAtIso = new Date().toISOString();

  // 15-second dedupe bucket when caller omits an explicit eventId
  const timeBucket = Math.floor(Date.now() / 15000);
  const dedupeKey =
    payload.eventId?.trim() ||
    `${bundle.batch.batchCode}:${sensorId}:${payload.tempC.toFixed(2)}:${durationMins}:${timeBucket}`;

  const id = `ev-${randomUUID()}`;
  const { inserted } = await insertTelemetryEventIdempotent({
    id,
    batchId: bundle.batch.id,
    sensorId,
    tempC: payload.tempC,
    ambientC,
    durationMins,
    location,
    recordedAtIso,
    source,
    dedupeKey,
  });

  const updatedEvents = inserted
    ? [
        ...bundle.events,
        {
          id,
          sensorId,
          tempC: payload.tempC,
          ambientC,
          durationMins,
          recordedAtIso,
          location,
        },
      ]
    : bundle.events;

  const profile = getDrugProfile(bundle.batch.drugClass);
  const thermalState = calculateBatchThermalState(
    bundle.batch.batchCode,
    profile,
    bundle.legs,
    updatedEvents,
  );

  const nextStatus = thermalState.cumulativeBreached
    ? 'BREACHED'
    : thermalState.riskLevel === 'CRITICAL'
      ? 'CRITICAL_ALERT'
      : 'ACTIVE_TRANSIT';

  await updateBatchStatusAndIssue(bundle.batch.id, nextStatus);

  const summaryText = `Batch ${bundle.batch.batchCode} (${bundle.batch.productName}) telemetry ${payload.tempC}°C at ${location}. Cumulative MKT ${thermalState.cumulativeMktC}°C (max ${thermalState.sopMaxMktC}°C). Remaining thermal budget: ${thermalState.remainingBudgetPct}%. Risk: ${thermalState.riskLevel}.`;
  const twgSynced = await syncBundleToTwg(
    { ...bundle.batch, status: nextStatus },
    summaryText,
    thermalState.riskLevel,
  );

  if (inserted && bundle.batch.jiraIssueKey) {
    const countdownLabel =
      thermalState.spoilageCountdownMins === null
        ? 'Stable (within safe band)'
        : `${thermalState.spoilageCountdownMins} mins until total thermal exhaustion`;

    const lines = [
      `🌡️ SHELFLIFE TELEMETRY ALERT — Batch ${bundle.batch.batchCode} (${thermalState.riskLevel})`,
      `Sensor ${sensorId} at ${location}: ${payload.tempC}°C (ambient ${ambientC}°C) for ${durationMins} mins.`,
      `Cumulative USP <1079> MKT: ${thermalState.cumulativeMktC}°C (SOP ceiling ${thermalState.sopMaxMktC}°C) | Remaining Thermal Budget: ${thermalState.remainingBudgetPct}% | Spoilage Countdown: ${countdownLabel}.`,
    ];
    if (thermalState.singleExcursionLooksSafe) {
      lines.push(
        `⚠️ ISOLATED AI TRAP DETECTED: Today's spike alone looks below 50% allowance, but prior legs already consumed most of the batch stability budget!`,
      );
    }
    await addJiraComment(bundle.batch.jiraIssueKey, lines);
  }

  await syncConfluenceSopProperty(bundle.batch.sopPageId);

  return {
    ok: true,
    deduplicated: !inserted,
    batchCode: bundle.batch.batchCode,
    jiraIssueKey: bundle.batch.jiraIssueKey,
    twgSynced,
    thermalState,
  };
}

export async function handleTelemetryWebtrigger(
  request: WebTriggerRequest,
): Promise<WebTriggerResponse> {
  if (request.method !== 'POST') {
    return jsonResponse(405, { ok: false, error: 'Method not allowed; use POST.' });
  }

  try {
    const parsed = JSON.parse(request.body || '{}') as Partial<TelemetryIngestionPayload>;
    if (!parsed.batchCode || typeof parsed.batchCode !== 'string') {
      return jsonResponse(400, { ok: false, error: 'Missing required string field: batchCode.' });
    }
    if (typeof parsed.tempC !== 'number') {
      return jsonResponse(400, { ok: false, error: 'Missing required numeric field: tempC.' });
    }

    const result = await ingestTelemetryEvent({
      batchCode: parsed.batchCode,
      sensorId: parsed.sensorId,
      tempC: parsed.tempC,
      ambientC: parsed.ambientC,
      durationMins: parsed.durationMins,
      location: parsed.location,
      source: parsed.source ?? 'EXTERNAL_WEBTRIGGER',
      eventId: parsed.eventId,
    });

    return jsonResponse(200, result as unknown as Record<string, unknown>);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Telemetry ingestion failed.';
    const status = message.includes('was not found') ? 404 : 400;
    return jsonResponse(status, { ok: false, error: message });
  }
}
