import type { SerializedSchema } from "@thirdlayer/sdk";
import type { PoolClient } from "../db/index.js";

export interface TableMeta {
  id: string;
  schema: SerializedSchema;
  primaryKey: string;
  version: number;
}

/** Resolve a table by name within the current tenant scope (or null if absent). */
export async function resolveTable(
  tx: PoolClient,
  tenantId: string,
  name: string,
): Promise<TableMeta | null> {
  const r = await tx.query<{
    id: string;
    schema: SerializedSchema;
    primary_key: string;
    version: number;
  }>(
    `SELECT id, schema, primary_key, version FROM table_definitions
      WHERE tenant_id = $1 AND name = $2`,
    [tenantId, name],
  );
  const row = r.rows[0];
  return row
    ? { id: row.id, schema: row.schema, primaryKey: row.primary_key, version: Number(row.version) }
    : null;
}
