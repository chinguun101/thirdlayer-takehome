# PostgreSQL — usage instructions

> The one fixed dependency: the take-home requires Postgres and **no schema-per-tenant**. Assumes Postgres **14+** (15+ preferred). Pair with whichever query layer is chosen (see that tool's file). Distilled from the design spec/rationale; add exact PostgreSQL doc URLs when the version is pinned.

## When we use it
Single shared database for all tenants: synced rows, schema metadata, per-sync state, idempotency keys (Spec §2). It is the only datastore.

## Storage conventions
- One shared `rows` table; flexible fields live in a `data jsonb` column; PK `(tenant_id, table_id, pk)`. The declared schema is **metadata** (`table_definitions.schema`), not physical DDL (schema-on-read; Rationale A1).
- Keep JSONB payloads modest — updating a row rewrites the whole value; large values get TOASTed out of line.

## Indexing
- Containment filters: `CREATE INDEX rows_data_gin ON rows USING gin (data jsonb_path_ops);`
- Sortable/filterable fields: composite **expression** indexes scoped to the tenant-table, ending in `pk`:
  ```sql
  CREATE INDEX ix_issues_created
    ON rows (tenant_id, table_id, (data->>'createdAt') DESC, pk DESC);
  ```
- `jsonb_path_ops` supports `@>` (containment) but **not** `?` (key-exists). Express multiSelect membership as `data @> '{"labels":["bug"]}'`.

## Tenant isolation
- Enable RLS on `rows`, `table_definitions`, `syncs`; policy `USING (tenant_id = current_setting('app.tenant_id')::uuid)`.
- Per request/transaction: `SET LOCAL app.tenant_id = '<tenant>'`. RLS is a **backstop** — still pass `tenant_id` explicitly in every query (Rationale C1).

## Concurrency / isolation levels
- List/query reads: `REPEATABLE READ` (snapshot isolation) so a multi-row read never observes a half-applied sync.
- Single-row reads and the sync apply: `READ COMMITTED` — blind upserts by PK are not read-modify-write (Rationale D1/D2).
- Partial JSONB updates from the API: a single atomic `jsonb_set(...)` statement (avoid read-modify-write lost updates).
- Upsert: `INSERT ... ON CONFLICT (tenant_id, table_id, pk) DO UPDATE SET data = EXCLUDED.data, ...`.

## Migrations
- Add field / widen type = metadata-only; bump `table_definitions.version`; fill declared defaults at read. **No table rewrite.**
- Reject narrowing/incompatible type changes unless an explicit transform is supplied (Spec §5).

## Keyset pagination (cursor)
```sql
SELECT ... FROM rows
WHERE tenant_id = $1 AND table_id = $2
  AND ((data->>'createdAt'), pk) < ($cursorTs, $cursorPk)   -- for DESC ordering
ORDER BY (data->>'createdAt') DESC, pk DESC
LIMIT $pageSize;
```
Never page with `OFFSET`.

## Gotchas / don't
- Don't string-concatenate user input into SQL — fully parameterize the filter→SQL compiler.
- Don't use `?`/`?|`/`?&` against a `jsonb_path_ops` GIN (unsupported) — use `@>`.
- Don't sort without a `pk` tiebreaker; don't page with `OFFSET`.
- Don't use a platform-generated autoincrement as the row key — dedup on the upstream's natural primary key (Rationale G3).

## Sources
- PostgreSQL docs: *JSON Types & Indexing* (`jsonb`, GIN, `jsonb_path_ops`), *Row Security Policies*, *Transaction Isolation*. Add exact URLs/versions when pinning.
