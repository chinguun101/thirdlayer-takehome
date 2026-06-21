import { Hono } from "hono";
import type { Context } from "hono";
import { compilePartialValidator, compileSchemaValidator, type TableSchema } from "@thirdlayer/sdk";
import { withTenant, type PoolClient } from "../db/index.js";
import { deleteRows, getRow, patchRow, upsertRows } from "../repo/rows.js";
import { fillReadDefaults } from "../schema/sql.js";
import { QueryError, queryRows, type QueryRequest } from "../query/index.js";
import { registerAdminRoutes } from "./admin.js";
import { resolveTenant } from "./auth.js";
import { mapError, NotFoundError } from "./errors.js";
import { consoleHtml } from "./console.js";
import { withIdempotency } from "./idempotency.js";
import { resolveTable, type TableMeta } from "./tables.js";

type Env = { Variables: { tenant: string } };

async function readJson<T>(c: Context): Promise<T> {
  try {
    return (await c.req.json()) as T;
  } catch {
    throw new QueryError("invalid JSON body");
  }
}

/** Build the data REST API (Spec §6.1). Stateless; one tenant-scoped transaction per request. */
export function createApp(): Hono<Env> {
  const app = new Hono<Env>();

  app.get("/health", (c) => c.json({ ok: true }));

  // Friendly index so hitting the root in a browser isn't a bare 404.
  app.get("/", (c) =>
    c.json({
      name: "ThirdLayer data API",
      auth: "Authorization: Bearer <api-key>",
      endpoints: {
        health: "GET /health",
        query: "POST /v1/tables/:table/query",
        getRow: "GET /v1/tables/:table/rows/:key",
        createRow: "POST /v1/tables/:table/rows",
        updateRow: "PATCH /v1/tables/:table/rows/:key",
        deleteRow: "DELETE /v1/tables/:table/rows/:key",
        listTables: "GET /v1/tables",
        console: "GET /console  (driveable demo control room)",
        adminOverview: "GET /admin/overview",
      },
    }),
  );

  // Driveable demo control room (cross-tenant; backed by the read-only /admin/* API).
  app.get("/console", (c) => c.html(consoleHtml));
  registerAdminRoutes(app);

  // Auth: API key → tenant_id, set for the request.
  app.use("/v1/*", async (c, next) => {
    const tenant = resolveTenant(c.req.header("authorization"), c.req.header("x-api-key"));
    if (!tenant) return c.json({ error: "unauthorized" }, 401);
    c.set("tenant", tenant);
    await next();
  });

  // List the tenant's tables (name, schema fields, live row count) — powers the dashboard.
  app.get("/v1/tables", async (c) => {
    const tenant = c.get("tenant");
    try {
      const tables = await withTenant(tenant, async (tx) => {
        const r = await tx.query<{
          name: string;
          primary_key: string;
          version: number;
          schema: Record<string, { type: string }>;
          row_count: string;
        }>(
          `SELECT td.name, td.primary_key, td.version, td.schema,
                  (SELECT count(*) FROM rows r
                    WHERE r.tenant_id = td.tenant_id AND r.table_id = td.id AND r.deleted_at IS NULL) AS row_count
             FROM table_definitions td WHERE td.tenant_id = $1 ORDER BY td.name`,
          [tenant],
        );
        return r.rows.map((row) => ({
          name: row.name,
          primaryKey: row.primary_key,
          version: row.version,
          rowCount: Number(row.row_count),
          fields: Object.fromEntries(Object.entries(row.schema).map(([k, v]) => [k, v.type])),
        }));
      });
      return c.json({ tables });
    } catch (err) {
      return mapError(c, err);
    }
  });

  // Filtered/sorted/paginated list. REPEATABLE READ so it never sees a half-applied sync.
  app.post("/v1/tables/:table/query", async (c) => {
    const tenant = c.get("tenant");
    const name = c.req.param("table");
    try {
      const body = await readJson<QueryRequest>(c);
      const out = await withTenant(
        tenant,
        async (tx) => {
          const meta = await requireTable(tx, tenant, name);
          return queryRows(tx, { tenantId: tenant, tableId: meta.id }, meta.schema, body);
        },
        { isolation: "repeatable read" },
      );
      return c.json(out);
    } catch (err) {
      return mapError(c, err);
    }
  });

  // Fetch one row.
  app.get("/v1/tables/:table/rows/:key", async (c) => {
    const tenant = c.get("tenant");
    const name = c.req.param("table");
    const key = c.req.param("key");
    try {
      const out = await withTenant(tenant, async (tx) => {
        const meta = await requireTable(tx, tenant, name);
        const row = await getRow(tx, { tenantId: tenant, tableId: meta.id }, key);
        if (!row) throw new NotFoundError(`row "${key}" not found`);
        return fillReadDefaults(row.data, meta.schema);
      });
      return c.json(out);
    } catch (err) {
      return mapError(c, err);
    }
  });

  // Create (upsert by primary key); honors Idempotency-Key.
  app.post("/v1/tables/:table/rows", async (c) => {
    const tenant = c.get("tenant");
    const name = c.req.param("table");
    const idemKey = c.req.header("idempotency-key");
    try {
      const body = await readJson<{ values?: Record<string, unknown> }>(c);
      const out = await withTenant(tenant, async (tx) => {
        const meta = await requireTable(tx, tenant, name);
        return withIdempotency(tx, tenant, idemKey, async () => {
          const values = compileSchemaValidator(meta.schema as TableSchema).parse(body.values ?? {});
          const pk = values[meta.primaryKey];
          if (typeof pk !== "string") {
            throw new QueryError(`values.${meta.primaryKey} (the primary key) must be a string`);
          }
          await upsertRows(tx, { tenantId: tenant, tableId: meta.id }, [{ pk, data: values }], {
            schemaVer: meta.version,
            runId: 0,
          });
          return fillReadDefaults(values, meta.schema);
        });
      });
      return c.json(out, 201);
    } catch (err) {
      return mapError(c, err);
    }
  });

  // Partial update.
  app.patch("/v1/tables/:table/rows/:key", async (c) => {
    const tenant = c.get("tenant");
    const name = c.req.param("table");
    const key = c.req.param("key");
    try {
      const body = await readJson<{ values?: Record<string, unknown> }>(c);
      const out = await withTenant(tenant, async (tx) => {
        const meta = await requireTable(tx, tenant, name);
        const patch = compilePartialValidator(meta.schema as TableSchema).parse(body.values ?? {});
        if (meta.primaryKey in patch && patch[meta.primaryKey] !== key) {
          throw new QueryError("cannot change the primary key via update");
        }
        const row = await patchRow(tx, { tenantId: tenant, tableId: meta.id }, key, patch);
        if (!row) throw new NotFoundError(`row "${key}" not found`);
        return fillReadDefaults(row.data, meta.schema);
      });
      return c.json(out);
    } catch (err) {
      return mapError(c, err);
    }
  });

  // Soft delete.
  app.delete("/v1/tables/:table/rows/:key", async (c) => {
    const tenant = c.get("tenant");
    const name = c.req.param("table");
    const key = c.req.param("key");
    try {
      await withTenant(tenant, async (tx) => {
        const meta = await requireTable(tx, tenant, name);
        const n = await deleteRows(tx, { tenantId: tenant, tableId: meta.id }, [key]);
        if (n === 0) throw new NotFoundError(`row "${key}" not found`);
      });
      return c.json({ deleted: true });
    } catch (err) {
      return mapError(c, err);
    }
  });

  // JSON 404 for any unmatched route (consistent with the API's error shape).
  app.notFound((c) => c.json({ error: "not found", hint: "GET / lists available endpoints" }, 404));

  return app;
}

async function requireTable(tx: PoolClient, tenant: string, name: string): Promise<TableMeta> {
  const meta = await resolveTable(tx, tenant, name);
  if (!meta) throw new NotFoundError(`table "${name}" not found`);
  return meta;
}
