import process from "node:process";
import { compileSchemaValidator } from "@thirdlayer/sdk";
import type { SyncMode, SyncRef, TableRef } from "@thirdlayer/sdk";
import { getPool, withTransaction } from "../db/index.js";
import { deleteRows, softDeleteStale, upsertRows, type RowScope, type UpsertInput } from "../repo/rows.js";
import { claimLease, heartbeat, type Lease } from "./lease.js";

/** Backstop against a buggy sync that never returns hasMore=false. */
const MAX_PAGES = 100_000;

/** Thrown when a fenced write is rejected because a newer lease exists (zombie worker). */
class FenceLostError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FenceLostError";
  }
}

interface SyncMeta {
  syncId: string;
  tableId: string;
  schemaVer: number;
}

interface Counts {
  pages: number;
  rowsUpserted: number;
  rowsDeleted: number;
  error?: string;
}

export interface RunResult {
  status: "success" | "error" | "skipped";
  runId?: number;
  pages: number;
  rowsUpserted: number;
  rowsDeleted: number;
  error?: string;
}

async function loadMeta(tenantId: string, syncName: string): Promise<SyncMeta | null> {
  const res = await getPool().query<{ sync_id: string; table_id: string; schema_ver: number }>(
    `SELECT s.id AS sync_id, s.table_id, td.version AS schema_ver
       FROM syncs s
       JOIN table_definitions td ON td.id = s.table_id
      WHERE s.tenant_id = $1 AND s.name = $2`,
    [tenantId, syncName],
  );
  const r = res.rows[0];
  return r ? { syncId: r.sync_id, tableId: r.table_id, schemaVer: Number(r.schema_ver) } : null;
}

async function readCursor(syncId: string): Promise<unknown> {
  const res = await getPool().query<{ cursor: unknown }>(
    `SELECT cursor FROM sync_state WHERE sync_id = $1`,
    [syncId],
  );
  return res.rows[0]?.cursor ?? undefined;
}

/**
 * Run a sync to completion (Spec §4.3). For each page: call the developer's `execute`,
 * validate the changes against the schema, then apply the upserts/deletes AND advance the
 * cursor in ONE transaction fenced by the lease epoch. On crash mid-run the last page replays
 * safely (idempotent upsert); a zombie worker's writes are rejected by the fence. Replace mode
 * reconciles (soft-deletes rows not seen this run) only after the final page.
 */
export async function runSync(args: {
  tenantId: string;
  syncRef: SyncRef;
  tableRef: TableRef;
  workerId?: string;
}): Promise<RunResult> {
  const { tenantId, syncRef, tableRef } = args;
  const workerId = args.workerId ?? `worker-${process.pid}`;

  const meta = await loadMeta(tenantId, syncRef.name);
  if (!meta) throw new Error(`sync "${syncRef.name}" is not deployed for this tenant`);

  const lease = await claimLease(meta.syncId, workerId);
  if (!lease) return { status: "skipped", pages: 0, rowsUpserted: 0, rowsDeleted: 0 };

  const validate = compileSchemaValidator(tableRef.schema);
  const scope: RowScope = { tenantId, tableId: meta.tableId };
  const counts: Counts = { pages: 0, rowsUpserted: 0, rowsDeleted: 0 };

  try {
    let cursor = await readCursor(meta.syncId);
    for (;;) {
      if (counts.pages >= MAX_PAGES) {
        throw new Error(`sync "${syncRef.name}" exceeded ${MAX_PAGES} pages without completing`);
      }
      const result = await syncRef.execute(cursor);

      const upserts: UpsertInput[] = [];
      const deletes: string[] = [];
      for (const change of result.changes) {
        if (change.type === "upsert") {
          upserts.push({ pk: change.key, data: validate.parse(change.values) });
        } else {
          deletes.push(change.key);
        }
      }

      await applyPageFenced(meta, lease, scope, upserts, deletes, result.nextState);

      counts.pages += 1;
      counts.rowsUpserted += upserts.length;
      counts.rowsDeleted += deletes.length;
      cursor = result.nextState;
      await heartbeat(meta.syncId, lease.epoch, workerId);
      if (!result.hasMore) break;
    }

    // Replace reconciliation runs only once the run completed through the final page.
    if (syncRef.mode === "replace") {
      counts.rowsDeleted += await reconcileFenced(meta, lease, scope);
    }

    await finalize(meta.syncId, lease, syncRef.mode, "success", counts);
    return { status: "success", runId: lease.runId, ...rest(counts) };
  } catch (err) {
    counts.error = err instanceof Error ? err.message : String(err);
    await finalize(meta.syncId, lease, syncRef.mode, "error", counts);
    const status = err instanceof FenceLostError ? "skipped" : "error";
    return { status, ...rest(counts), error: counts.error };
  }
}

function rest(c: Counts): { pages: number; rowsUpserted: number; rowsDeleted: number } {
  return { pages: c.pages, rowsUpserted: c.rowsUpserted, rowsDeleted: c.rowsDeleted };
}

/** Apply one page's changes and advance the cursor atomically, gated by the fencing token. */
async function applyPageFenced(
  meta: SyncMeta,
  lease: Lease,
  scope: RowScope,
  upserts: UpsertInput[],
  deletes: string[],
  nextState: unknown,
): Promise<void> {
  await withTransaction(async (tx) => {
    if (upserts.length) {
      await upsertRows(tx, scope, upserts, { schemaVer: meta.schemaVer, runId: lease.runId });
    }
    if (deletes.length) await deleteRows(tx, scope, deletes);

    const advanced = await tx.query(
      `UPDATE sync_state SET cursor = $2::jsonb WHERE sync_id = $1 AND lease_epoch = $3`,
      [meta.syncId, nextState === undefined ? null : JSON.stringify(nextState), lease.epoch],
    );
    if (advanced.rowCount === 0) {
      throw new FenceLostError(`apply rejected: lease epoch ${lease.epoch} was superseded`);
    }
  });
}

/** Soft-delete rows not seen in this run, fenced. */
async function reconcileFenced(meta: SyncMeta, lease: Lease, scope: RowScope): Promise<number> {
  return withTransaction(async (tx) => {
    const fence = await tx.query(`SELECT 1 FROM sync_state WHERE sync_id = $1 AND lease_epoch = $2`, [
      meta.syncId,
      lease.epoch,
    ]);
    if (fence.rowCount === 0) {
      throw new FenceLostError(`reconcile rejected: lease epoch ${lease.epoch} was superseded`);
    }
    return softDeleteStale(tx, scope, lease.runId);
  });
}

/**
 * Close out the run. Updates to `sync_state` are gated by the fencing token, so a worker that
 * lost its lease cannot clobber the new owner's state. Replace clears the cursor on success
 * (next run starts fresh); incremental keeps it (carries forward).
 */
async function finalize(
  syncId: string,
  lease: Lease,
  mode: SyncMode,
  status: "success" | "error",
  counts: Counts,
): Promise<void> {
  await withTransaction(async (tx) => {
    if (status === "success") {
      await tx.query(
        `UPDATE sync_state
            SET status = 'idle', last_success_at = now(), last_error = NULL, lease_owner = NULL,
                cursor = CASE WHEN $3 = 'replace' THEN NULL ELSE cursor END
          WHERE sync_id = $1 AND lease_epoch = $2`,
        [syncId, lease.epoch, mode],
      );
    } else {
      await tx.query(
        `UPDATE sync_state SET status = 'error', last_error = $3, lease_owner = NULL
          WHERE sync_id = $1 AND lease_epoch = $2`,
        [syncId, lease.epoch, counts.error ?? "error"],
      );
    }
    await tx.query(
      `UPDATE sync_runs
          SET status = $2, finished_at = now(), pages = $3, rows_upserted = $4, rows_deleted = $5, error = $6
        WHERE id = $1`,
      [lease.runId, status, counts.pages, counts.rowsUpserted, counts.rowsDeleted, counts.error ?? null],
    );
  });
}
