import type { PoolClient } from "../db/index.js";

/** Anything we can run a query on: a pooled client (inside a txn) or the pool itself. */
export type Queryable = Pick<PoolClient, "query">;

export interface RowRecord {
  pk: string;
  data: Record<string, unknown>;
  schema_ver: number;
  deleted_at: Date | null;
  updated_at: Date;
}

export interface UpsertInput {
  pk: string;
  data: Record<string, unknown>;
}

export interface RowScope {
  tenantId: string;
  tableId: string;
}

/**
 * Batch upsert by primary key — the apply primitive (Spec §4.3). Idempotent: replaying the
 * same rows is a no-op-equivalent. A previously soft-deleted row is revived (`deleted_at`
 * reset). `runId` stamps `last_seen_run` for replace-mode reconciliation; on update we keep
 * the GREATEST so an out-of-band write (runId 0) can't regress a synced row's watermark.
 * The whole batch is one statement (one round-trip), so it composes inside the apply txn.
 */
export async function upsertRows(
  q: Queryable,
  scope: RowScope,
  rows: UpsertInput[],
  opts: { schemaVer: number; runId?: number },
): Promise<number> {
  if (rows.length === 0) return 0;
  const payload = JSON.stringify(rows.map((r) => ({ pk: r.pk, data: r.data })));
  const res = await q.query(
    `INSERT INTO rows (tenant_id, table_id, pk, data, schema_ver, last_seen_run)
     SELECT $1, $2, e->>'pk', e->'data', $3, $4
       FROM jsonb_array_elements($5::jsonb) AS e
     ON CONFLICT (tenant_id, table_id, pk) DO UPDATE
       SET data          = EXCLUDED.data,
           schema_ver    = EXCLUDED.schema_ver,
           last_seen_run = GREATEST(rows.last_seen_run, EXCLUDED.last_seen_run),
           deleted_at    = NULL,
           updated_at    = now()`,
    [scope.tenantId, scope.tableId, opts.schemaVer, opts.runId ?? 0, payload],
  );
  return res.rowCount ?? 0;
}

/** Soft-delete rows by primary key (sets `deleted_at`). Idempotent (skips already-deleted). */
export async function deleteRows(q: Queryable, scope: RowScope, keys: string[]): Promise<number> {
  if (keys.length === 0) return 0;
  const res = await q.query(
    `UPDATE rows SET deleted_at = now(), updated_at = now()
      WHERE tenant_id = $1 AND table_id = $2 AND pk = ANY($3::text[]) AND deleted_at IS NULL`,
    [scope.tenantId, scope.tableId, keys],
  );
  return res.rowCount ?? 0;
}

/**
 * Replace-mode reconciliation: soft-delete rows not seen in `runId` (Spec §4.4). Only the
 * caller's final-page guarantee makes this safe — a partial run must never call this.
 */
export async function softDeleteStale(
  q: Queryable,
  scope: RowScope,
  runId: number,
): Promise<number> {
  const res = await q.query(
    `UPDATE rows SET deleted_at = now(), updated_at = now()
      WHERE tenant_id = $1 AND table_id = $2 AND last_seen_run < $3 AND deleted_at IS NULL`,
    [scope.tenantId, scope.tableId, runId],
  );
  return res.rowCount ?? 0;
}

/**
 * Partial update via a single atomic `jsonb ||` merge (no read-modify-write, so no lost-update
 * race against a concurrent sync apply — Rationale D2). Top-level keys in `patch` overwrite;
 * absent keys are left unchanged; arrays are replaced wholesale. Returns the updated row, or
 * null if it doesn't exist / is soft-deleted.
 */
export async function patchRow(
  q: Queryable,
  scope: RowScope,
  pk: string,
  patch: Record<string, unknown>,
): Promise<RowRecord | null> {
  const res = await q.query<RowRecord>(
    `UPDATE rows SET data = data || $4::jsonb, updated_at = now()
      WHERE tenant_id = $1 AND table_id = $2 AND pk = $3 AND deleted_at IS NULL
    RETURNING pk, data, schema_ver, deleted_at, updated_at`,
    [scope.tenantId, scope.tableId, pk, JSON.stringify(patch)],
  );
  return res.rows[0] ?? null;
}

/** Fetch one live row by primary key, or null if absent / soft-deleted. */
export async function getRow(
  q: Queryable,
  scope: RowScope,
  pk: string,
): Promise<RowRecord | null> {
  const res = await q.query<RowRecord>(
    `SELECT pk, data, schema_ver, deleted_at, updated_at
       FROM rows
      WHERE tenant_id = $1 AND table_id = $2 AND pk = $3 AND deleted_at IS NULL`,
    [scope.tenantId, scope.tableId, pk],
  );
  return res.rows[0] ?? null;
}

/** Minimal live-row listing (pk order). The filter/sort/keyset compiler arrives in Phase 5. */
export async function listRaw(
  q: Queryable,
  scope: RowScope,
  opts: { limit?: number } = {},
): Promise<RowRecord[]> {
  const res = await q.query<RowRecord>(
    `SELECT pk, data, schema_ver, deleted_at, updated_at
       FROM rows
      WHERE tenant_id = $1 AND table_id = $2 AND deleted_at IS NULL
      ORDER BY pk
      LIMIT $3`,
    [scope.tenantId, scope.tableId, opts.limit ?? 100],
  );
  return res.rows;
}

/** Count live rows in a tenant-table (test/observability helper). */
export async function countLive(q: Queryable, scope: RowScope): Promise<number> {
  const res = await q.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM rows
      WHERE tenant_id = $1 AND table_id = $2 AND deleted_at IS NULL`,
    [scope.tenantId, scope.tableId],
  );
  return Number(res.rows[0]?.n ?? 0);
}
