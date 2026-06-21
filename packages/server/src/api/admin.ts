import process from "node:process";
import type { Hono } from "hono";
import { withTransaction } from "../db/index.js";
import { queryRows, type QueryRequest } from "../query/index.js";
import { mapError } from "./errors.js";
import { registerInspectRoutes } from "./inspect.js";
import { registerScenarioRoutes } from "./scenarios.js";
import { resolveTable } from "./tables.js";

type Env = { Variables: { tenant: string } };

const MAX_TABLES = 500;

function adminAuthorized(authHeader?: string, tokenHeader?: string): boolean {
  const required = process.env.ADMIN_TOKEN;
  if (!required) return true; // dev/demo: open when no token is configured
  const bearer = /^Bearer\s+(.+)$/i.exec(authHeader ?? "")?.[1];
  return (bearer ?? tokenHeader) === required;
}

/**
 * Mount the cross-tenant, READ-ONLY admin API (powers the /console). Runs as the privileged role
 * (`withTransaction` — bypasses RLS) so it can see every tenant; this is deliberately NOT the
 * tenant-scoped data API. Gated by `ADMIN_TOKEN`; when unset it is open (local demo only).
 * Never expose publicly without a token.
 */
export function registerAdminRoutes(app: Hono<Env>): void {
  app.use("/admin/*", async (c, next) => {
    if (!adminAuthorized(c.req.header("authorization"), c.req.header("x-admin-token"))) {
      return c.json({ error: "admin unauthorized" }, 401);
    }
    await next();
  });

  // Every tenant with its tables + live row counts, plus platform totals.
  app.get("/admin/overview", async (c) => {
    try {
      const { tableRows, totals } = await withTransaction(async (tx) => {
        const t = await tx.query<{
          tenant_id: string;
          id: string;
          name: string;
          primary_key: string;
          version: number;
          schema: Record<string, { type: string }>;
          row_count: string;
        }>(
          `SELECT td.tenant_id, td.id, td.name, td.primary_key, td.version, td.schema,
                  (SELECT count(*) FROM rows r
                    WHERE r.tenant_id = td.tenant_id AND r.table_id = td.id AND r.deleted_at IS NULL) AS row_count
             FROM table_definitions td ORDER BY td.tenant_id, td.name LIMIT ${MAX_TABLES}`,
        );
        const agg = await tx.query<{ tenants: string; tables: string; live_rows: string; runs: string }>(
          `SELECT (SELECT count(DISTINCT tenant_id) FROM table_definitions) AS tenants,
                  (SELECT count(*) FROM table_definitions)                  AS tables,
                  (SELECT count(*) FROM rows WHERE deleted_at IS NULL)      AS live_rows,
                  (SELECT count(*) FROM sync_runs)                          AS runs`,
        );
        return { tableRows: t.rows, totals: agg.rows[0]! };
      });

      const byTenant = new Map<
        string,
        { name: string; tableId: string; primaryKey: string; version: number; rowCount: number; fields: Record<string, string> }[]
      >();
      for (const r of tableRows) {
        const list = byTenant.get(r.tenant_id) ?? [];
        list.push({
          name: r.name,
          tableId: r.id,
          primaryKey: r.primary_key,
          version: r.version,
          rowCount: Number(r.row_count),
          fields: Object.fromEntries(Object.entries(r.schema).map(([k, v]) => [k, v.type])),
        });
        byTenant.set(r.tenant_id, list);
      }

      return c.json({
        totals: {
          tenants: Number(totals.tenants),
          tables: Number(totals.tables),
          liveRows: Number(totals.live_rows),
          runs: Number(totals.runs),
        },
        tenants: [...byTenant].map(([tenantId, tables]) => ({ tenantId, tables })),
      });
    } catch (err) {
      return mapError(c, err);
    }
  });

  // Rows for any tenant+table (reuses the data query compiler).
  app.post("/admin/rows", async (c) => {
    try {
      const body = (await c.req.json()) as { tenant?: string; table?: string } & QueryRequest;
      if (!body.tenant || !body.table) {
        return c.json({ error: "tenant and table are required" }, 400);
      }
      const out = await withTransaction(
        async (tx) => {
          const meta = await resolveTable(tx, body.tenant!, body.table!);
          if (!meta) return null;
          const res = await queryRows(tx, { tenantId: body.tenant!, tableId: meta.id }, meta.schema, body);
          return {
            ...res,
            primaryKey: meta.primaryKey,
            fields: Object.fromEntries(Object.entries(meta.schema).map(([k, v]) => [k, v.type])),
          };
        },
        { isolation: "repeatable read" },
      );
      if (!out) return c.json({ error: "table not found" }, 404);
      return c.json(out);
    } catch (err) {
      return mapError(c, err);
    }
  });

  // Recent sync runs across all tenants.
  app.get("/admin/runs", async (c) => {
    const limit = Math.min(Math.max(Number(c.req.query("limit")) || 50, 1), 200);
    try {
      const rows = await withTransaction((tx) =>
        tx
          .query<{
            id: string;
            tenant_id: string;
            sync: string;
            status: string;
            pages: number;
            rows_upserted: string;
            rows_deleted: string;
            started_at: Date;
            finished_at: Date | null;
          }>(
            `SELECT sr.id, s.tenant_id, s.name AS sync, sr.status, sr.pages, sr.rows_upserted, sr.rows_deleted,
                    sr.started_at, sr.finished_at
               FROM sync_runs sr JOIN syncs s ON s.id = sr.sync_id
              ORDER BY sr.id DESC LIMIT $1`,
            [limit],
          )
          .then((r) => r.rows),
      );
      // Postgres returns bigint as a string; coerce the numeric fields for a clean JSON API.
      const runs = rows.map((x) => ({
        id: Number(x.id),
        tenant_id: x.tenant_id,
        sync: x.sync,
        status: x.status,
        pages: Number(x.pages),
        rows_upserted: Number(x.rows_upserted),
        rows_deleted: Number(x.rows_deleted),
        started_at: x.started_at,
        finished_at: x.finished_at,
      }));
      return c.json({ runs });
    } catch (err) {
      return mapError(c, err);
    }
  });

  // Per-sync state (cursor + lease) across all tenants.
  app.get("/admin/syncs", async (c) => {
    try {
      const syncs = await withTransaction((tx) =>
        tx
          .query(
            `SELECT s.tenant_id, s.name, s.mode, s.schedule, ss.status, ss.cursor, ss.lease_epoch,
                    ss.last_success_at, ss.last_error
               FROM syncs s JOIN sync_state ss ON ss.sync_id = s.id
              ORDER BY s.tenant_id, s.name`,
          )
          .then((r) => r.rows),
      );
      return c.json({ syncs });
    } catch (err) {
      return mapError(c, err);
    }
  });

  // Look-under-the-hood (DB browser + EXPLAIN) and the driveable demo scenarios.
  registerInspectRoutes(app);
  registerScenarioRoutes(app);
}
