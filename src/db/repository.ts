import { sql, type UpdateQueryResponse } from '@forge/sql';
import type {
  ColdDepot,
  DispositionDecision,
  DrugClass,
  LedgerDispositionRecord,
  TelemetryReadingInput,
  TransitLegInput,
} from '../core/types';
import { ensureDatabaseReady } from './migrations';

export interface BatchRow {
  id: string;
  batch_code: string;
  product_name: string;
  drug_class: string;
  doses: number;
  value_usd: number | string;
  jira_issue_key: string | null;
  sop_page_id: string | null;
  sop_page_version: number;
  origin_hub: string;
  dest_hub: string;
  status: string;
  created_at: string;
}

export interface TransitLegRow {
  id: string;
  batch_id: string;
  leg_number: number;
  hub_name: string;
  carrier: string;
  avg_temp_c: number;
  peak_temp_c: number;
  duration_mins: number;
  budget_burned_pct: number;
  started_at: string;
  ended_at: string | null;
}

export interface TelemetryEventRow {
  id: string;
  batch_id: string;
  sensor_id: string;
  temp_c: number;
  ambient_c: number;
  duration_mins: number;
  location: string;
  recorded_at: string;
  source: string;
  dedupe_key: string;
}

export interface ColdDepotRow {
  id: string;
  name: string;
  region: string;
  temp_band: string;
  capacity_pallets: number;
  free_pallets: number;
  eta_mins: number;
  reroute_cost_usd: number | string;
  owner_team_hint: string;
}

export interface DispositionRow {
  id: string;
  batch_id: string;
  decision: string;
  mkt_c: number;
  remaining_budget_pct: number;
  qp_account_id: string;
  qp_display_name: string;
  rationale: string;
  sop_citation: string;
  sop_page_id: string;
  sop_page_version: number;
  prev_hash: string;
  record_hash: string;
  signed_at: string;
}

interface AppSettingRow {
  setting_key: string;
  setting_value: string;
  updated_at: string;
}

export interface BatchRecord {
  id: string;
  batchCode: string;
  productName: string;
  drugClass: DrugClass;
  doses: number;
  valueUsd: number;
  jiraIssueKey: string | null;
  sopPageId: string | null;
  sopPageVersion: number;
  originHub: string;
  destHub: string;
  status: string;
  createdAt: string;
}

export interface BatchBundle {
  batch: BatchRecord;
  legs: TransitLegInput[];
  events: TelemetryReadingInput[];
  dispositions: LedgerDispositionRecord[];
}

function mapBatchRow(row: BatchRow): BatchRecord {
  return {
    id: row.id,
    batchCode: row.batch_code,
    productName: row.product_name,
    drugClass: row.drug_class as DrugClass,
    doses: Number(row.doses),
    valueUsd: Number(row.value_usd),
    jiraIssueKey: row.jira_issue_key,
    sopPageId: row.sop_page_id,
    sopPageVersion: Number(row.sop_page_version),
    originHub: row.origin_hub,
    destHub: row.dest_hub,
    status: row.status,
    createdAt: row.created_at,
  };
}

function mapLegRow(row: TransitLegRow): TransitLegInput {
  return {
    legNumber: Number(row.leg_number),
    hubName: row.hub_name,
    carrier: row.carrier,
    avgTempC: Number(row.avg_temp_c),
    peakTempC: Number(row.peak_temp_c),
    durationMins: Number(row.duration_mins),
    startedAtIso: row.started_at,
    endedAtIso: row.ended_at,
  };
}

function mapTelemetryRow(row: TelemetryEventRow): TelemetryReadingInput {
  return {
    id: row.id,
    sensorId: row.sensor_id,
    tempC: Number(row.temp_c),
    ambientC: Number(row.ambient_c),
    durationMins: Number(row.duration_mins),
    recordedAtIso: row.recorded_at,
    location: row.location,
  };
}

function mapDepotRow(row: ColdDepotRow): ColdDepot {
  return {
    id: row.id,
    name: row.name,
    region: row.region,
    tempBand: row.temp_band,
    capacityPallets: Number(row.capacity_pallets),
    freePallets: Number(row.free_pallets),
    etaMins: Number(row.eta_mins),
    rerouteCostUsd: Number(row.reroute_cost_usd),
    ownerTeamHint: row.owner_team_hint,
  };
}

function mapDispositionRow(row: DispositionRow): LedgerDispositionRecord {
  return {
    id: row.id,
    batchId: row.batch_id,
    decision: row.decision as DispositionDecision,
    mktC: Number(row.mkt_c),
    remainingBudgetPct: Number(row.remaining_budget_pct),
    qpAccountId: row.qp_account_id,
    qpDisplayName: row.qp_display_name,
    rationale: row.rationale,
    sopCitation: row.sop_citation,
    sopPageId: row.sop_page_id,
    sopPageVersion: Number(row.sop_page_version),
    prevHash: row.prev_hash,
    recordHash: row.record_hash,
    timestampIso: row.signed_at,
  };
}

export async function getSetting(key: string): Promise<string | null> {
  await ensureDatabaseReady();
  const res = await sql
    .prepare<AppSettingRow>('SELECT setting_key, setting_value, updated_at FROM app_settings WHERE setting_key = ? LIMIT 1')
    .bindParams(key)
    .execute();
  return res.rows[0]?.setting_value ?? null;
}

export async function setSetting(key: string, value: string): Promise<void> {
  await ensureDatabaseReady();
  const now = new Date().toISOString();
  await sql
    .prepare<UpdateQueryResponse>(
      `INSERT INTO app_settings (setting_key, setting_value, updated_at)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_at = VALUES(updated_at)`,
    )
    .bindParams(key, value, now)
    .execute();
}

export async function clearTelemetryAndLogsForReset(): Promise<void> {
  await ensureDatabaseReady();
  await sql.prepare<UpdateQueryResponse>('DELETE FROM telemetry_events').execute();
  await sql.prepare<UpdateQueryResponse>('DELETE FROM transit_legs').execute();
  await sql.prepare<UpdateQueryResponse>('DELETE FROM dispositions').execute();
  await sql.prepare<UpdateQueryResponse>('DELETE FROM cold_depots').execute();
  await sql.prepare<UpdateQueryResponse>('DELETE FROM batches').execute();
}

export async function upsertBatch(batch: BatchRecord): Promise<void> {
  await ensureDatabaseReady();
  await sql
    .prepare<UpdateQueryResponse>(
      `INSERT INTO batches (
         id, batch_code, product_name, drug_class, doses, value_usd,
         jira_issue_key, sop_page_id, sop_page_version, origin_hub, dest_hub, status, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         product_name = VALUES(product_name),
         drug_class = VALUES(drug_class),
         doses = VALUES(doses),
         value_usd = VALUES(value_usd),
         jira_issue_key = COALESCE(VALUES(jira_issue_key), jira_issue_key),
         sop_page_id = COALESCE(VALUES(sop_page_id), sop_page_id),
         sop_page_version = VALUES(sop_page_version),
         origin_hub = VALUES(origin_hub),
         dest_hub = VALUES(dest_hub),
         status = VALUES(status)`,
    )
    .bindParams(
      batch.id,
      batch.batchCode,
      batch.productName,
      batch.drugClass,
      batch.doses,
      batch.valueUsd,
      batch.jiraIssueKey,
      batch.sopPageId,
      batch.sopPageVersion,
      batch.originHub,
      batch.destHub,
      batch.status,
      batch.createdAt,
    )
    .execute();
}

export async function insertTransitLeg(
  id: string,
  batchId: string,
  leg: TransitLegInput,
  budgetBurnedPct: number,
): Promise<void> {
  await ensureDatabaseReady();
  await sql
    .prepare<UpdateQueryResponse>(
      `INSERT INTO transit_legs (
         id, batch_id, leg_number, hub_name, carrier, avg_temp_c, peak_temp_c,
         duration_mins, budget_burned_pct, started_at, ended_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         avg_temp_c = VALUES(avg_temp_c),
         peak_temp_c = VALUES(peak_temp_c),
         duration_mins = VALUES(duration_mins),
         budget_burned_pct = VALUES(budget_burned_pct)`,
    )
    .bindParams(
      id,
      batchId,
      leg.legNumber,
      leg.hubName,
      leg.carrier,
      leg.avgTempC,
      leg.peakTempC,
      leg.durationMins,
      budgetBurnedPct,
      leg.startedAtIso,
      leg.endedAtIso,
    )
    .execute();
}

export async function upsertColdDepot(depot: ColdDepot): Promise<void> {
  await ensureDatabaseReady();
  await sql
    .prepare<UpdateQueryResponse>(
      `INSERT INTO cold_depots (
         id, name, region, temp_band, capacity_pallets, free_pallets,
         eta_mins, reroute_cost_usd, owner_team_hint
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         name = VALUES(name),
         region = VALUES(region),
         temp_band = VALUES(temp_band),
         capacity_pallets = VALUES(capacity_pallets),
         free_pallets = VALUES(free_pallets),
         eta_mins = VALUES(eta_mins),
         reroute_cost_usd = VALUES(reroute_cost_usd),
         owner_team_hint = VALUES(owner_team_hint)`,
    )
    .bindParams(
      depot.id,
      depot.name,
      depot.region,
      depot.tempBand,
      depot.capacityPallets,
      depot.freePallets,
      depot.etaMins,
      depot.rerouteCostUsd,
      depot.ownerTeamHint,
    )
    .execute();
}

export async function insertTelemetryEventIdempotent(params: {
  id: string;
  batchId: string;
  sensorId: string;
  tempC: number;
  ambientC: number;
  durationMins: number;
  location: string;
  recordedAtIso: string;
  source: string;
  dedupeKey: string;
}): Promise<{ inserted: boolean }> {
  await ensureDatabaseReady();
  const res = await sql
    .prepare<UpdateQueryResponse>(
      `INSERT IGNORE INTO telemetry_events (
         id, batch_id, sensor_id, temp_c, ambient_c, duration_mins,
         location, recorded_at, source, dedupe_key
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bindParams(
      params.id,
      params.batchId,
      params.sensorId,
      params.tempC,
      params.ambientC,
      params.durationMins,
      params.location,
      params.recordedAtIso,
      params.source,
      params.dedupeKey,
    )
    .execute();
  return { inserted: res.rows.affectedRows > 0 };
}

export async function updateBatchStatusAndIssue(
  batchId: string,
  status: string,
  jiraIssueKey?: string,
): Promise<void> {
  await ensureDatabaseReady();
  if (jiraIssueKey) {
    await sql
      .prepare<UpdateQueryResponse>(
        'UPDATE batches SET status = ?, jira_issue_key = ? WHERE id = ?',
      )
      .bindParams(status, jiraIssueKey, batchId)
      .execute();
  } else {
    await sql
      .prepare<UpdateQueryResponse>('UPDATE batches SET status = ? WHERE id = ?')
      .bindParams(status, batchId)
      .execute();
  }
}

export async function insertDisposition(record: LedgerDispositionRecord): Promise<void> {
  await ensureDatabaseReady();
  await sql
    .prepare<UpdateQueryResponse>(
      `INSERT INTO dispositions (
         id, batch_id, decision, mkt_c, remaining_budget_pct,
         qp_account_id, qp_display_name, rationale, sop_citation,
         sop_page_id, sop_page_version, prev_hash, record_hash, signed_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bindParams(
      record.id,
      record.batchId,
      record.decision,
      record.mktC,
      record.remainingBudgetPct,
      record.qpAccountId,
      record.qpDisplayName,
      record.rationale,
      record.sopCitation,
      record.sopPageId,
      record.sopPageVersion,
      record.prevHash,
      record.recordHash,
      record.timestampIso,
    )
    .execute();
}

export async function listColdDepots(): Promise<ColdDepot[]> {
  await ensureDatabaseReady();
  const res = await sql
    .prepare<ColdDepotRow>('SELECT * FROM cold_depots ORDER BY eta_mins ASC LIMIT 50')
    .execute();
  return res.rows.map(mapDepotRow);
}

export async function listAllDispositionsChronological(): Promise<LedgerDispositionRecord[]> {
  await ensureDatabaseReady();
  const res = await sql
    .prepare<DispositionRow>('SELECT * FROM dispositions ORDER BY signed_at ASC, id ASC LIMIT 500')
    .execute();
  return res.rows.map(mapDispositionRow);
}

export async function getLatestDispositionHash(): Promise<string | null> {
  await ensureDatabaseReady();
  const res = await sql
    .prepare<Pick<DispositionRow, 'record_hash'>>(
      'SELECT record_hash FROM dispositions ORDER BY signed_at DESC, id DESC LIMIT 1',
    )
    .execute();
  return res.rows[0]?.record_hash ?? null;
}

/**
 * Loads all batches with legs, telemetry events, and dispositions using 4 flat queries (zero N+1).
 */
export async function listAllBatchBundles(): Promise<BatchBundle[]> {
  await ensureDatabaseReady();
  const [batchesRes, legsRes, eventsRes, dispositionsRes] = await Promise.all([
    sql.prepare<BatchRow>('SELECT * FROM batches ORDER BY created_at ASC LIMIT 100').execute(),
    sql.prepare<TransitLegRow>('SELECT * FROM transit_legs ORDER BY leg_number ASC LIMIT 1000').execute(),
    sql.prepare<TelemetryEventRow>('SELECT * FROM telemetry_events ORDER BY recorded_at ASC LIMIT 1000').execute(),
    sql.prepare<DispositionRow>('SELECT * FROM dispositions ORDER BY signed_at ASC, id ASC LIMIT 1000').execute(),
  ]);

  const legsByBatch = new Map<string, TransitLegInput[]>();
  for (const row of legsRes.rows) {
    const list = legsByBatch.get(row.batch_id) ?? [];
    list.push(mapLegRow(row));
    legsByBatch.set(row.batch_id, list);
  }

  const eventsByBatch = new Map<string, TelemetryReadingInput[]>();
  for (const row of eventsRes.rows) {
    const list = eventsByBatch.get(row.batch_id) ?? [];
    list.push(mapTelemetryRow(row));
    eventsByBatch.set(row.batch_id, list);
  }

  const dispositionsByBatch = new Map<string, LedgerDispositionRecord[]>();
  for (const row of dispositionsRes.rows) {
    const list = dispositionsByBatch.get(row.batch_id) ?? [];
    list.push(mapDispositionRow(row));
    dispositionsByBatch.set(row.batch_id, list);
  }

  return batchesRes.rows.map((row) => ({
    batch: mapBatchRow(row),
    legs: legsByBatch.get(row.id) ?? [],
    events: eventsByBatch.get(row.id) ?? [],
    dispositions: dispositionsByBatch.get(row.id) ?? [],
  }));
}

export async function getBatchBundleByCodeOrIssue(
  batchCodeOrIssueKey: string,
): Promise<BatchBundle | null> {
  await ensureDatabaseReady();
  const normalized = batchCodeOrIssueKey.trim().toUpperCase();
  const batchRes = await sql
    .prepare<BatchRow>(
      'SELECT * FROM batches WHERE UPPER(batch_code) = ? OR UPPER(jira_issue_key) = ? LIMIT 1',
    )
    .bindParams(normalized, normalized)
    .execute();

  const batchRow = batchRes.rows[0];
  if (!batchRow) {
    return null;
  }

  const [legsRes, eventsRes, dispRes] = await Promise.all([
    sql
      .prepare<TransitLegRow>(
        'SELECT * FROM transit_legs WHERE batch_id = ? ORDER BY leg_number ASC LIMIT 200',
      )
      .bindParams(batchRow.id)
      .execute(),
    sql
      .prepare<TelemetryEventRow>(
        'SELECT * FROM telemetry_events WHERE batch_id = ? ORDER BY recorded_at ASC LIMIT 200',
      )
      .bindParams(batchRow.id)
      .execute(),
    sql
      .prepare<DispositionRow>(
        'SELECT * FROM dispositions WHERE batch_id = ? ORDER BY signed_at ASC, id ASC LIMIT 200',
      )
      .bindParams(batchRow.id)
      .execute(),
  ]);

  return {
    batch: mapBatchRow(batchRow),
    legs: legsRes.rows.map(mapLegRow),
    events: eventsRes.rows.map(mapTelemetryRow),
    dispositions: dispRes.rows.map(mapDispositionRow),
  };
}

export async function listBatchesBySopPageId(sopPageId: string): Promise<BatchRecord[]> {
  await ensureDatabaseReady();
  const res = await sql
    .prepare<BatchRow>('SELECT * FROM batches WHERE sop_page_id = ? ORDER BY created_at ASC LIMIT 100')
    .bindParams(sopPageId)
    .execute();
  return res.rows.map(mapBatchRow);
}
