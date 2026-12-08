export interface MigrationDefinition {
  name: string;
  statement: string;
}

export const SCHEMA_MIGRATIONS: readonly MigrationDefinition[] = [
  {
    name: 'v001_create_batches',
    statement: `CREATE TABLE IF NOT EXISTS batches (
      id VARCHAR(64) PRIMARY KEY,
      batch_code VARCHAR(32) NOT NULL UNIQUE,
      product_name VARCHAR(128) NOT NULL,
      drug_class VARCHAR(48) NOT NULL,
      doses INT NOT NULL,
      value_usd DECIMAL(14, 2) NOT NULL,
      jira_issue_key VARCHAR(32) NULL,
      sop_page_id VARCHAR(64) NULL,
      sop_page_version INT NOT NULL DEFAULT 1,
      origin_hub VARCHAR(96) NOT NULL,
      dest_hub VARCHAR(96) NOT NULL,
      status VARCHAR(32) NOT NULL,
      created_at VARCHAR(40) NOT NULL,
      INDEX idx_batches_jira_key (jira_issue_key),
      INDEX idx_batches_sop_page (sop_page_id)
    )`,
  },
  {
    name: 'v002_create_transit_legs',
    statement: `CREATE TABLE IF NOT EXISTS transit_legs (
      id VARCHAR(64) PRIMARY KEY,
      batch_id VARCHAR(64) NOT NULL,
      leg_number INT NOT NULL,
      hub_name VARCHAR(96) NOT NULL,
      carrier VARCHAR(96) NOT NULL,
      avg_temp_c DOUBLE NOT NULL,
      peak_temp_c DOUBLE NOT NULL,
      duration_mins INT NOT NULL,
      budget_burned_pct DOUBLE NOT NULL,
      started_at VARCHAR(40) NOT NULL,
      ended_at VARCHAR(40) NULL,
      INDEX idx_legs_batch_leg (batch_id, leg_number)
    )`,
  },
  {
    name: 'v003_create_telemetry_events',
    statement: `CREATE TABLE IF NOT EXISTS telemetry_events (
      id VARCHAR(64) PRIMARY KEY,
      batch_id VARCHAR(64) NOT NULL,
      sensor_id VARCHAR(64) NOT NULL,
      temp_c DOUBLE NOT NULL,
      ambient_c DOUBLE NOT NULL,
      duration_mins INT NOT NULL DEFAULT 30,
      location VARCHAR(96) NOT NULL,
      recorded_at VARCHAR(40) NOT NULL,
      source VARCHAR(32) NOT NULL,
      dedupe_key VARCHAR(128) NOT NULL UNIQUE,
      INDEX idx_telemetry_batch_time (batch_id, recorded_at)
    )`,
  },
  {
    name: 'v004_create_cold_depots',
    statement: `CREATE TABLE IF NOT EXISTS cold_depots (
      id VARCHAR(64) PRIMARY KEY,
      name VARCHAR(128) NOT NULL,
      region VARCHAR(64) NOT NULL,
      temp_band VARCHAR(32) NOT NULL,
      capacity_pallets INT NOT NULL,
      free_pallets INT NOT NULL,
      eta_mins INT NOT NULL,
      reroute_cost_usd DECIMAL(12, 2) NOT NULL,
      owner_team_hint VARCHAR(96) NOT NULL
    )`,
  },
  {
    name: 'v005_create_dispositions',
    statement: `CREATE TABLE IF NOT EXISTS dispositions (
      id VARCHAR(64) PRIMARY KEY,
      batch_id VARCHAR(64) NOT NULL,
      decision VARCHAR(32) NOT NULL,
      mkt_c DOUBLE NOT NULL,
      remaining_budget_pct DOUBLE NOT NULL,
      qp_account_id VARCHAR(128) NOT NULL,
      qp_display_name VARCHAR(128) NOT NULL,
      rationale TEXT NOT NULL,
      sop_citation VARCHAR(128) NOT NULL,
      sop_page_id VARCHAR(64) NOT NULL,
      sop_page_version INT NOT NULL,
      prev_hash VARCHAR(64) NOT NULL,
      record_hash VARCHAR(64) NOT NULL,
      signed_at VARCHAR(40) NOT NULL,
      INDEX idx_disp_batch_signed (batch_id, signed_at),
      INDEX idx_disp_signed (signed_at)
    )`,
  },
  {
    name: 'v006_create_app_settings',
    statement: `CREATE TABLE IF NOT EXISTS app_settings (
      setting_key VARCHAR(64) PRIMARY KEY,
      setting_value TEXT NOT NULL,
      updated_at VARCHAR(40) NOT NULL
    )`,
  },
  {
    name: 'v007_add_dispositions_prev_hash_unique',
    statement: `ALTER TABLE dispositions ADD UNIQUE INDEX uq_disp_prev_hash (prev_hash)`,
  },
  {
    name: 'v008_idx_disp_signed_id',
    statement: `CREATE INDEX idx_disp_signed_id ON dispositions (signed_at, id)`,
  },
  {
    name: 'v009_idx_cold_depots_eta',
    statement: `CREATE INDEX idx_depots_eta ON cold_depots (eta_mins)`,
  },
  {
    name: 'v010_idx_batches_created',
    statement: `CREATE INDEX idx_batches_created ON batches (created_at)`,
  },
  {
    name: 'v011_add_dispositions_chain_seq',
    statement: `ALTER TABLE dispositions ADD COLUMN chain_seq BIGINT NULL`,
  },
  {
    name: 'v012_add_dispositions_chain_seq_unique',
    statement: `CREATE UNIQUE INDEX uq_disp_chain_seq ON dispositions (chain_seq)`,
  },
];
