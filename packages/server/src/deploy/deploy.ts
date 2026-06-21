import type { Project, SerializedSchema } from "@thirdlayer/sdk";
import { serializeSchema } from "@thirdlayer/sdk";
import { withTransaction } from "../db/index.js";
import { assertSafeFieldName } from "../schema/sql.js";
import { diffSchema } from "./schema-diff.js";
import { ensureIndexes } from "./indexes.js";

export interface DeployedTable {
  name: string;
  id: string;
  version: number;
  created: boolean;
  migrated: boolean;
}
export interface DeployedSync {
  name: string;
  id: string;
  created: boolean;
}
export interface DeployResult {
  tables: DeployedTable[];
  syncs: DeployedSync[];
}

/**
 * Deploy a project for a tenant (Spec §8): upsert table definitions (running the schema
 * migration policy), ensure expression indexes, and register syncs with a `sync_state` row.
 * Idempotent — redeploying an unchanged project bumps nothing. Runs as one control-plane
 * transaction (cross-tenant privileged path).
 */
export async function deployProject(tenantId: string, project: Project): Promise<DeployResult> {
  return withTransaction(async (tx) => {
    const tables: DeployedTable[] = [];
    const idByName = new Map<string, string>();

    for (const t of project.tables) {
      for (const key of Object.keys(t.schema)) assertSafeFieldName(key);
      const serialized = serializeSchema(t.schema);

      const existing = await tx.query<{
        id: string;
        primary_key: string;
        schema: SerializedSchema;
        version: number;
      }>(
        `SELECT id, primary_key, schema, version FROM table_definitions
          WHERE tenant_id = $1 AND name = $2`,
        [tenantId, t.name],
      );

      if (existing.rowCount === 0) {
        const ins = await tx.query<{ id: string }>(
          `INSERT INTO table_definitions (tenant_id, name, primary_key, schema, version)
           VALUES ($1, $2, $3, $4::jsonb, 1) RETURNING id`,
          [tenantId, t.name, t.primaryKey, JSON.stringify(serialized)],
        );
        const id = ins.rows[0]!.id;
        await ensureIndexes(tx, id, serialized);
        idByName.set(t.name, id);
        tables.push({ name: t.name, id, version: 1, created: true, migrated: false });
        continue;
      }

      const row = existing.rows[0]!;
      if (row.primary_key !== t.primaryKey) {
        throw new Error(
          `table "${t.name}": cannot change primaryKey ("${row.primary_key}" → "${t.primaryKey}")`,
        );
      }
      const diff = diffSchema(row.schema, serialized);
      if (!diff.compatible) {
        throw new Error(`table "${t.name}" schema change rejected:\n- ${diff.errors.join("\n- ")}`);
      }
      const migrated = diff.changes.length > 0;
      const version = migrated ? row.version + 1 : row.version;
      await tx.query(
        `UPDATE table_definitions SET schema = $3::jsonb, version = $4, updated_at = now()
          WHERE id = $1 AND tenant_id = $2`,
        [row.id, tenantId, JSON.stringify(serialized), version],
      );
      await ensureIndexes(tx, row.id, serialized);
      idByName.set(t.name, row.id);
      tables.push({ name: t.name, id: row.id, version, created: false, migrated });
    }

    const syncs: DeployedSync[] = [];
    for (const s of project.syncs) {
      const tableId = idByName.get(s.tableName);
      if (!tableId) throw new Error(`sync "${s.name}" references unknown table "${s.tableName}"`);

      const existing = await tx.query<{ id: string }>(
        `SELECT id FROM syncs WHERE tenant_id = $1 AND name = $2`,
        [tenantId, s.name],
      );
      if (existing.rowCount === 0) {
        const ins = await tx.query<{ id: string }>(
          `INSERT INTO syncs (tenant_id, table_id, name, mode, schedule)
           VALUES ($1, $2, $3, $4, $5) RETURNING id`,
          [tenantId, tableId, s.name, s.mode, s.schedule],
        );
        const id = ins.rows[0]!.id;
        await tx.query(`INSERT INTO sync_state (sync_id) VALUES ($1) ON CONFLICT (sync_id) DO NOTHING`, [
          id,
        ]);
        syncs.push({ name: s.name, id, created: true });
      } else {
        const id = existing.rows[0]!.id;
        await tx.query(`UPDATE syncs SET table_id = $2, mode = $3, schedule = $4 WHERE id = $1`, [
          id,
          tableId,
          s.mode,
          s.schedule,
        ]);
        await tx.query(`INSERT INTO sync_state (sync_id) VALUES ($1) ON CONFLICT (sync_id) DO NOTHING`, [
          id,
        ]);
        syncs.push({ name: s.name, id, created: false });
      }
    }

    return { tables, syncs };
  });
}
