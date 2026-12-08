import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { WebTriggerRequest, WebTriggerResponse } from '@forge/api';
import { calculateBatchThermalState, getDrugProfile } from '../core/thermodynamics';
import type { BatchThermalState } from '../core/types';
import {
  getBatchBundleByCodeOrIssue,
  getSetting,
  insertTelemetryEventIdempotent,
  setSetting,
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

const MAX_TELEMETRY_BODY_BYTES = 16_384;
const SIGNATURE_MAX_SKEW_SECONDS = 300;
const TELEMETRY_SECRET_KEY = 'telemetry_ingest_secret';

export async function ensureTelemetryIngestSecret(): Promise<string> {
  const existing = (await getSetting(TELEMETRY_SECRET_KEY))?.trim();
  if (existing && existing.length >= 16) {
    return existing;
  }
  const generated = randomBytes(24).toString('hex');
  await setSetting(TELEMETRY_SECRET_KEY, generated);
  return generated;
}

export async function rotateTelemetryIngestSecret(): Promise<string> {
  const generated = randomBytes(24).toString('hex');
  await setSetting(TELEMETRY_SECRET_KEY, generated);
  return generated;
}

function getAllowedCorsHeaders(): Record<string, string[]> {
  const allowedOrigin =
    process.env.SHELFLIFE_ALLOWED_ORIGIN?.trim() || 'https://shelflife.ckellz.dev';
  return {
    'Content-Type': ['application/json'],
    'Access-Control-Allow-Origin': [allowedOrigin],
    'Access-Control-Allow-Methods': ['POST, OPTIONS'],
    'Access-Control-Allow-Headers': [
      'Content-Type, Authorization, X-Shelflife-Secret, X-Shelflife-Signature',
    ],
    Vary: ['Origin'],
  };
}

function jsonResponse(statusCode: number, body: Record<string, unknown>): WebTriggerResponse {
  return {
    statusCode,
    headers: getAllowedCorsHeaders(),
    body: JSON.stringify(body),
  };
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

function timingSafeStringMatch(provided: string | undefined, expected: string): boolean {
  if (!provided) return false;
  const a = createHash('sha256').update(provided, 'utf8').digest();
  const b = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(a, b);
}

function verifyTelemetryAuth(
  headers: Record<string, string[]> | undefined,
  rawBody: string,
  secret: string,
): boolean {
  const sigHeader = getHeaderCaseInsensitive(headers, 'x-shelflife-signature')?.trim();
  if (sigHeader) {
    const parts = Object.fromEntries(
      sigHeader.split(',').map((part) => {
        const idx = part.indexOf('=');
        return idx === -1 ? [part.trim(), ''] : [part.slice(0, idx).trim(), part.slice(idx + 1).trim()];
      }),
    );
    const ts = Number(parts.t);
    const sig = parts.v1;
    if (!Number.isFinite(ts) || !sig) return false;
    const nowSec = Math.floor(Date.now() / 1000);
    if (Math.abs(nowSec - ts) > SIGNATURE_MAX_SKEW_SECONDS) return false;
    const expectedHmac = createHmac('sha256', secret)
      .update(`${ts}.${rawBody}`, 'utf8')
      .digest('hex');
    return timingSafeStringMatch(sig, expectedHmac);
  }

  const secretHeader = getHeaderCaseInsensitive(headers, 'x-shelflife-secret')?.trim();
  if (secretHeader && timingSafeStringMatch(secretHeader, secret)) {
    return true;
  }

  const authHeader = getHeaderCaseInsensitive(headers, 'authorization')?.trim();
  if (authHeader?.startsWith('Bearer ')) {
    const token = authHeader.slice('Bearer '.length).trim();
    return timingSafeStringMatch(token, secret);
  }

  return false;
}

/**
 * Shared telemetry ingestion pipeline used by both the external webtrigger
 * (shelflife.ckellz.dev) and the in-app Command Tower Crisis Simulator button.
 */
export async function ingestTelemetryEvent(
  payload: TelemetryIngestionPayload,
): Promise<TelemetryIngestionResult> {
  const normalizedCode = payload.batchCode.trim().toUpperCase();
  if (!normalizedCode || normalizedCode.length > 32) {
    throw new Error('Invalid batchCode.');
  }
  const bundle = await getBatchBundleByCodeOrIssue(normalizedCode);
  if (!bundle) {
    throw new Error(`Batch "${normalizedCode}" was not found. Seed Demo World first.`);
  }

  if (!Number.isFinite(payload.tempC) || payload.tempC < -100 || payload.tempC > 85) {
    throw new Error(`Invalid tempC reading: ${String(payload.tempC)}`);
  }

  const ambientC =
    payload.ambientC !== undefined ? payload.ambientC : 38.0;
  if (!Number.isFinite(ambientC) || ambientC < -100 || ambientC > 85) {
    throw new Error(`Invalid ambientC reading: ${String(payload.ambientC)}`);
  }

  const durationMins =
    payload.durationMins !== undefined &&
    Number.isFinite(payload.durationMins) &&
    payload.durationMins > 0
      ? Math.min(1440, Math.round(payload.durationMins))
      : 30;

  const sensorId = ((payload.sensorId ?? 'REEFER-R42').trim() || 'REEFER-R42').slice(0, 64);
  const location = ((payload.location ?? 'Lagos Tarmac Apron').trim() || 'Lagos Tarmac Apron').slice(0, 96);
  const source = ((payload.source ?? 'WEBHOOK').trim() || 'WEBHOOK').slice(0, 32);
  const recordedAtIso = new Date().toISOString();

  // 15-second dedupe bucket when caller omits an explicit eventId
  const timeBucket = Math.floor(Date.now() / 15000);
  const rawDedupeKey =
    payload.eventId?.trim() ||
    `${bundle.batch.batchCode}:${sensorId}:${payload.tempC.toFixed(2)}:${durationMins}:${timeBucket}`;
  const dedupeKey =
    rawDedupeKey.length <= 128
      ? rawDedupeKey
      : createHash('sha256').update(rawDedupeKey, 'utf8').digest('hex');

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

  if (!inserted) {
    return {
      ok: true,
      deduplicated: true,
      batchCode: bundle.batch.batchCode,
      jiraIssueKey: bundle.batch.jiraIssueKey,
      twgSynced: 0,
      thermalState,
    };
  }

  const nextStatus = thermalState.cumulativeBreached
    ? 'BREACHED'
    : thermalState.riskLevel === 'CRITICAL'
      ? 'CRITICAL_ALERT'
      : 'ACTIVE_TRANSIT';

  await updateBatchStatusAndIssue(bundle.batch.id, nextStatus);

  const summaryText = `Batch ${bundle.batch.batchCode} (${bundle.batch.productName}) telemetry ${payload.tempC}°C at ${location}. Cumulative MKT ${thermalState.cumulativeMktC}°C (max ${thermalState.sopMaxMktC}°C). Remaining thermal budget: ${thermalState.remainingBudgetPct}%. Risk: ${thermalState.riskLevel}.`;

  const commentTask = bundle.batch.jiraIssueKey
    ? (() => {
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
        return addJiraComment(bundle.batch.jiraIssueKey, lines);
      })()
    : Promise.resolve();

  const [twgRes] = await Promise.allSettled([
    syncBundleToTwg(
      { ...bundle.batch, status: nextStatus },
      summaryText,
      thermalState.riskLevel,
    ),
    commentTask,
    syncConfluenceSopProperty(bundle.batch.sopPageId),
  ]);
  const twgSynced = twgRes.status === 'fulfilled' ? twgRes.value : 0;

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
  if ((request.method as string) === 'OPTIONS') {
    return {
      statusCode: 204,
      headers: getAllowedCorsHeaders(),
      body: '',
    };
  }

  if (request.method !== 'POST') {
    return jsonResponse(405, { ok: false, error: 'Method not allowed; use POST.' });
  }

  const envSecret = process.env.SHELFLIFE_TELEMETRY_SECRET?.trim() || '';
  const installSecret = (await getSetting(TELEMETRY_SECRET_KEY))?.trim() || '';
  const validSecrets = [envSecret, installSecret].filter((s) => s.length > 0);
  if (validSecrets.length === 0) {
    return jsonResponse(503, { ok: false, error: 'Telemetry webhook authentication is not configured.' });
  }

  const rawBody = request.body ?? '';
  if (Buffer.byteLength(rawBody, 'utf8') > MAX_TELEMETRY_BODY_BYTES) {
    return jsonResponse(413, { ok: false, error: 'Payload too large.' });
  }

  const contentType = getHeaderCaseInsensitive(request.headers, 'content-type') ?? '';
  if (!contentType.toLowerCase().includes('application/json')) {
    return jsonResponse(415, { ok: false, error: 'Content-Type must be application/json.' });
  }

  if (!validSecrets.some((secret) => verifyTelemetryAuth(request.headers, rawBody, secret))) {
    return jsonResponse(401, { ok: false, error: 'Unauthorized telemetry caller.' });
  }

  let parsed: Partial<TelemetryIngestionPayload>;
  try {
    parsed = JSON.parse(rawBody || '{}') as Partial<TelemetryIngestionPayload>;
  } catch {
    return jsonResponse(400, { ok: false, error: 'Invalid JSON payload.' });
  }

  if (!parsed.batchCode || typeof parsed.batchCode !== 'string') {
    return jsonResponse(400, { ok: false, error: 'Missing required string field: batchCode.' });
  }
  if (typeof parsed.tempC !== 'number') {
    return jsonResponse(400, { ok: false, error: 'Missing required numeric field: tempC.' });
  }

  try {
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
    const message = err instanceof Error ? err.message : '';
    if (message.includes('was not found')) {
      return jsonResponse(404, { ok: false, error: 'Batch was not found.' });
    }
    if (message.startsWith('Invalid ')) {
      return jsonResponse(400, { ok: false, error: message });
    }
    console.error('Telemetry webtrigger error:', err);
    return jsonResponse(500, { ok: false, error: 'Telemetry ingestion failed.' });
  }
}
