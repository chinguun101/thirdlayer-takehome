-- 0001_init.sql — initial schema for ThirdLayer
-- Source of truth: ../../../../design/ThirdLayer-Design-Spec.md  (§2.2 schema, §2.3 RLS)
-- Review before applying. Requires the pgcrypto extension for gen_random_uuid().

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- A tenant-defined table and its current declared schema
CREATE TABLE table_definitions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL,
  name         text NOT NULL,                 -- e.g. "issues"
  primary_key  text NOT NULL,                 -- field name used as the row key
  schema       jsonb NOT NULL,                -- { field_name: {type, options, nullable, default, indexed} }
  version      int  NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);

-- The shared row store for all tenant-tables
CREATE TABLE rows (
  tenant_id     uuid NOT NULL,
  table_id      uuid NOT NULL REFERENCES table_definitions(id) ON DELETE CASCADE,
  pk            text NOT NULL,                 -- value of the declared primaryKey
  data          jsonb NOT NULL,                -- the typed payload
  schema_ver    int  NOT NULL,                 -- schema version this row was written under
  last_seen_run bigint NOT NULL DEFAULT 0,     -- replace-mode reconciliation watermark
  deleted_at    timestamptz,                   -- soft delete: NULL means live (§4.4)
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, table_id, pk)
);
-- Indexes are partial on live rows (reads always filter deleted_at IS NULL):
CREATE INDEX rows_data_gin ON rows USING gin (data jsonb_path_ops) WHERE deleted_at IS NULL;
-- Per-field composite expression indexes are created on deploy for sortable/filterable fields, also WHERE deleted_at IS NULL.

-- A declared sync bound to a table
CREATE TABLE syncs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL,
  table_id    uuid NOT NULL REFERENCES table_definitions(id) ON DELETE CASCADE,
  name        text NOT NULL,
  mode        text NOT NULL CHECK (mode IN ('replace','incremental')),
  schedule    text NOT NULL DEFAULT 'manual',
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);

-- Per-sync cursor + lease (consumer offset + fencing token)
CREATE TABLE sync_state (
  sync_id          uuid PRIMARY KEY REFERENCES syncs(id) ON DELETE CASCADE,
  cursor           jsonb,
  status           text NOT NULL DEFAULT 'idle',  -- idle | running | error
  lease_epoch      bigint NOT NULL DEFAULT 0,      -- fencing token, monotonic
  lease_owner      text,
  lease_expires_at timestamptz,
  current_run_id   bigint,
  last_success_at  timestamptz,
  last_error       text
);

-- Append-only run log (observability + monotonic run id)
CREATE TABLE sync_runs (
  id            bigserial PRIMARY KEY,
  sync_id       uuid NOT NULL REFERENCES syncs(id) ON DELETE CASCADE,
  run_epoch     bigint NOT NULL,
  started_at    timestamptz NOT NULL DEFAULT now(),
  finished_at   timestamptz,
  status        text NOT NULL DEFAULT 'running',   -- running | success | error
  pages         int  NOT NULL DEFAULT 0,
  rows_upserted bigint NOT NULL DEFAULT 0,
  rows_deleted  bigint NOT NULL DEFAULT 0,
  error         text
);

-- End-to-end duplicate suppression for API writes
CREATE TABLE idempotency_keys (
  tenant_id   uuid NOT NULL,
  request_id  text NOT NULL,
  response    jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, request_id)
);

-- Row-Level Security: defense-in-depth tenant isolation (still pass tenant_id in every query).
-- The data layer runs `set_config('app.tenant_id', '<tenant>', true)` per request/transaction.
--
-- `rows` is the data plane: it is also FORCEd, so even the table-owning role we connect as
-- is constrained by the policy. Every code path that touches `rows` is tenant-scoped, so this
-- is a true backstop, not just decoration.
-- `table_definitions` and `syncs` are control-plane metadata that the platform itself reads
-- across tenants (e.g. the scheduler scanning all due syncs), so they are ENABLEd but not
-- FORCEd; isolation there rests on the mandatory explicit tenant_id predicate in the repo layer.
ALTER TABLE rows              ENABLE ROW LEVEL SECURITY;
ALTER TABLE rows              FORCE  ROW LEVEL SECURITY;
ALTER TABLE table_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE syncs             ENABLE ROW LEVEL SECURITY;

CREATE POLICY rows_tenant_isolation ON rows
  USING      (tenant_id = current_setting('app.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);
CREATE POLICY table_definitions_tenant_isolation ON table_definitions
  USING      (tenant_id = current_setting('app.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);
CREATE POLICY syncs_tenant_isolation ON syncs
  USING      (tenant_id = current_setting('app.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);
