import { createHash } from "node:crypto";
import type { SerializedSchema } from "@thirdlayer/sdk";
import type { PoolClient } from "../db/index.js";
import { SCALAR_TYPES, assertUuid, scalarFieldExpr } from "../schema/sql.js";

/** Deterministic, ≤63-char index name unique per (table, field). */
function indexName(tableId: string, field: string): string {
  const h = createHash("sha1").update(`${tableId}:${field}`).digest("hex").slice(0, 24);
  return `ix_rows_${h}`;
}

/**
 * Ensure a composite expression index exists for every `indexed` scalar field (Spec §6.4).
 * Indexes are partial on live rows AND on this table's `table_id`, so the per-type cast in the
 * expression only ever evaluates this table's rows — a shared global index would break inserts
 * for another table whose same-named field holds an incompatible value. Idempotent
 * (`IF NOT EXISTS`); non-scalar fields rely on the global GIN on `data`.
 */
export async function ensureIndexes(
  tx: PoolClient,
  tableId: string,
  schema: SerializedSchema,
): Promise<string[]> {
  assertUuid(tableId);
  const created: string[] = [];
  for (const [name, spec] of Object.entries(schema)) {
    if (!spec.indexed || !SCALAR_TYPES.has(spec.type)) continue;
    const expr = scalarFieldExpr(spec.type, name);
    const idx = indexName(tableId, name);
    await tx.query(
      `CREATE INDEX IF NOT EXISTS ${idx} ON rows (tenant_id, table_id, ${expr}, pk)
        WHERE deleted_at IS NULL AND table_id = '${tableId}'::uuid`,
    );
    created.push(idx);
  }
  return created;
}
