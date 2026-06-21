import type { Hono } from "hono";
import { withTransaction } from "../db/index.js";
import { buildQuery, type FilterNode, type SortSpec } from "../query/index.js";
import { mapError } from "./errors.js";
import { resolveTable } from "./tables.js";

type Env = { Variables: { tenant: string } };

// The whole physical schema — whitelisted so the browser endpoints never run arbitrary SQL.
const PHYSICAL_TABLES = [
  "table_definitions",
  "rows",
  "syncs",
  "sync_state",
  "sync_runs",
  "idempotency_keys",
  "schema_migrations",
] as const;
type PhysicalTable = (typeof PHYSICAL_TABLES)[number];
const isPhysical = (t: string): t is PhysicalTable => (PHYSICAL_TABLES as readonly string[]).includes(t);

/** Read-only "look under the hood" endpoints: a Postgres browser + a live EXPLAIN. */
export function registerInspectRoutes(app: Hono<Env>): void {
  // Every physical table + row count (the "whole Postgres" view).
  app.get("/admin/db/tables", async (c) => {
    try {
      const tables = await withTransaction(async (tx) => {
        const out: { table: string; rows: number }[] = [];
        for (const t of PHYSICAL_TABLES) {
          const r = await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${t}`); // t is a whitelisted constant
          out.push({ table: t, rows: Number(r.rows[0]?.n ?? 0) });
        }
        return out;
      });
      return c.json({ tables });
    } catch (err) {
      return mapError(c, err);
    }
  });

  // Raw rows of one physical table.
  app.get("/admin/db/:table", async (c) => {
    const t = c.req.param("table");
    if (!isPhysical(t)) return c.json({ error: `unknown table "${t}"` }, 404);
    const limit = Math.min(Math.max(Number(c.req.query("limit")) || 25, 1), 200);
    try {
      const out = await withTransaction(async (tx) => {
        const r = await tx.query(`SELECT * FROM ${t} LIMIT $1`, [limit]);
        return { table: t, columns: r.fields.map((f) => f.name), rows: r.rows };
      });
      return c.json(out);
    } catch (err) {
      return mapError(c, err);
    }
  });

  // Columns + indexes + RLS policies for one physical table ("how it's designed").
  app.get("/admin/db/:table/ddl", async (c) => {
    const t = c.req.param("table");
    if (!isPhysical(t)) return c.json({ error: `unknown table "${t}"` }, 404);
    try {
      const out = await withTransaction(async (tx) => {
        const columns = (
          await tx.query(
            `SELECT column_name, data_type, is_nullable, column_default
               FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = $1
              ORDER BY ordinal_position`,
            [t],
          )
        ).rows;
        const indexes = (
          await tx.query(`SELECT indexname, indexdef FROM pg_indexes WHERE tablename = $1 ORDER BY indexname`, [t])
        ).rows;
        const policies = (
          await tx.query(`SELECT policyname, cmd, qual, with_check FROM pg_policies WHERE tablename = $1`, [t])
        ).rows;
        return { table: t, columns, indexes, policies };
      });
      return c.json(out);
    } catch (err) {
      return mapError(c, err);
    }
  });

  // EXPLAIN the exact compiled query for a tenant/table — proves index usage.
  app.post("/admin/explain", async (c) => {
    try {
      const body = (await c.req.json()) as {
        tenant?: string;
        table?: string;
        filter?: FilterNode;
        sorts?: SortSpec[];
        page_size?: number;
      };
      if (!body.tenant || !body.table) return c.json({ error: "tenant and table are required" }, 400);
      const out = await withTransaction(async (tx) => {
        const meta = await resolveTable(tx, body.tenant!, body.table!);
        if (!meta) return null;
        const { sql, params } = buildQuery({ tenantId: body.tenant!, tableId: meta.id }, meta.schema, body);
        const plan = await tx.query<Record<string, string>>(`EXPLAIN ${sql}`, params);
        return { sql, plan: plan.rows.map((r) => r["QUERY PLAN"]) };
      });
      if (!out) return c.json({ error: "table not found" }, 404);
      return c.json(out);
    } catch (err) {
      return mapError(c, err);
    }
  });
}
