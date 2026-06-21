import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { field, serializeSchema } from "@thirdlayer/sdk";
import { closePool, withTenant, withTransaction } from "../db/index.js";
import { ensureTestDatabaseReady, freshTenant, seedTableDef } from "../db/testing.js";
import { upsertRows, type RowScope } from "../repo/rows.js";
import { QueryError } from "./filter.js";
import { queryRows, type QueryRequest } from "./query.js";

const issuesSchema = {
  id: field.text(),
  title: field.text(),
  state: field.select(["open", "in_progress", "closed"]),
  comments: field.number({ indexed: true }),
  labels: field.multiSelect(),
  createdAt: field.datetime({ indexed: true }),
  isUrgent: field.boolean(),
};
const serialized = serializeSchema(issuesSchema);

const DATA = [
  { id: "1", title: "Alpha bug", state: "open", comments: 5, labels: ["bug"], createdAt: "2026-01-01T00:00:00Z", isUrgent: true },
  { id: "2", title: "Beta task", state: "in_progress", comments: 2, labels: ["feature", "ui"], createdAt: "2026-01-02T00:00:00Z", isUrgent: false },
  { id: "3", title: "Gamma bug", state: "open", comments: 9, labels: ["bug", "urgent"], createdAt: "2026-01-03T00:00:00Z", isUrgent: true },
  { id: "4", title: "Delta done", state: "closed", comments: 0, labels: [], createdAt: "2026-01-04T00:00:00Z", isUrgent: false },
  { id: "5", title: "Epsilon", state: "open", comments: 7, labels: ["ui"], createdAt: "2026-01-05T00:00:00Z", isUrgent: false },
];

async function setup(): Promise<RowScope> {
  const tenantId = freshTenant();
  const tableId = await seedTableDef(tenantId);
  const scope = { tenantId, tableId };
  await withTransaction((tx) =>
    upsertRows(
      tx,
      scope,
      DATA.map((d) => ({ pk: d.id, data: d })),
      { schemaVer: 1, runId: 1 },
    ),
  );
  return scope;
}

function run(scope: RowScope, req: QueryRequest) {
  return withTenant(scope.tenantId, (tx) => queryRows(tx, scope, serialized, req), {
    isolation: "repeatable read",
  });
}

const ids = (r: { results: Record<string, unknown>[] }) => r.results.map((x) => String(x.id));
const sortedIds = (r: { results: Record<string, unknown>[] }) => ids(r).sort();

describe("query compiler", () => {
  beforeAll(async () => {
    await ensureTestDatabaseReady();
  });
  afterAll(async () => {
    await closePool();
  });

  it("compound and / or", async () => {
    const scope = await setup();
    const andRes = await run(scope, {
      filter: {
        and: [
          { property: "state", select: { equals: "open" } },
          { property: "isUrgent", checkbox: { equals: true } },
        ],
      },
    });
    expect(sortedIds(andRes)).toEqual(["1", "3"]);

    const orRes = await run(scope, {
      filter: {
        or: [
          { property: "state", select: { equals: "closed" } },
          { property: "comments", number: { gte: 7 } },
        ],
      },
    });
    expect(sortedIds(orRes)).toEqual(["3", "4", "5"]);
  });

  it("text contains / starts_with", async () => {
    const scope = await setup();
    expect(sortedIds(await run(scope, { filter: { property: "title", text: { contains: "bug" } } }))).toEqual(["1", "3"]);
    expect(ids(await run(scope, { filter: { property: "title", text: { starts_with: "Del" } } }))).toEqual(["4"]);
  });

  it("number gt / in and select in", async () => {
    const scope = await setup();
    expect(sortedIds(await run(scope, { filter: { property: "comments", number: { gt: 5 } } }))).toEqual(["3", "5"]);
    expect(sortedIds(await run(scope, { filter: { property: "comments", number: { in: [0, 2] } } }))).toEqual(["2", "4"]);
    expect(sortedIds(await run(scope, { filter: { property: "state", select: { in: ["open"] } } }))).toEqual(["1", "3", "5"]);
  });

  it("multiSelect contains / any / all", async () => {
    const scope = await setup();
    expect(sortedIds(await run(scope, { filter: { property: "labels", multiSelect: { contains: "bug" } } }))).toEqual(["1", "3"]);
    expect(sortedIds(await run(scope, { filter: { property: "labels", multiSelect: { contains_any: ["urgent", "feature"] } } }))).toEqual(["2", "3"]);
    expect(sortedIds(await run(scope, { filter: { property: "labels", multiSelect: { contains_all: ["bug", "urgent"] } } }))).toEqual(["3"]);
  });

  it("datetime after", async () => {
    const scope = await setup();
    const res = await run(scope, { filter: { property: "createdAt", datetime: { after: "2026-01-03T00:00:00Z" } } });
    expect(sortedIds(res)).toEqual(["4", "5"]);
  });

  it("neutralizes SQL injection in filter values", async () => {
    const scope = await setup();
    const malicious = await run(scope, {
      filter: { property: "title", text: { equals: "x'; DROP TABLE rows; --" } },
    });
    expect(malicious.results).toEqual([]);
    // The table is intact — a normal query still works.
    const after = await run(scope, { filter: { property: "state", select: { equals: "open" } } });
    expect(sortedIds(after)).toEqual(["1", "3", "5"]);
  });

  it("keyset pagination is stable and gap-free (comments desc)", async () => {
    const scope = await setup();
    const collected: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    for (;;) {
      const res = await run(scope, {
        sorts: [{ property: "comments", direction: "descending" }],
        page_size: 2,
        start_cursor: cursor,
      });
      collected.push(...ids(res));
      pages += 1;
      if (!res.has_more) break;
      cursor = res.next_cursor ?? undefined;
    }
    // comments: 3→9, 5→7, 1→5, 2→2, 4→0
    expect(collected).toEqual(["3", "5", "1", "2", "4"]);
    expect(pages).toBe(3);
  });

  it("paginates an ascending datetime sort across all rows", async () => {
    const scope = await setup();
    const collected: string[] = [];
    let cursor: string | undefined;
    for (;;) {
      const res = await run(scope, {
        sorts: [{ property: "createdAt", direction: "ascending" }],
        page_size: 2,
        start_cursor: cursor,
      });
      collected.push(...ids(res));
      if (!res.has_more) break;
      cursor = res.next_cursor ?? undefined;
    }
    expect(collected).toEqual(["1", "2", "3", "4", "5"]);
  });

  it("rejects an unknown property", async () => {
    const scope = await setup();
    await expect(run(scope, { filter: { property: "nope", text: { equals: "x" } } })).rejects.toBeInstanceOf(
      QueryError,
    );
  });

  it("json field: stored round-trip + containment filter", async () => {
    const schema = serializeSchema({ id: field.text(), meta: field.json() });
    const tenantId = freshTenant();
    const tableId = await seedTableDef(tenantId);
    const scope = { tenantId, tableId };
    await withTransaction((tx) =>
      upsertRows(
        tx,
        scope,
        [
          { pk: "1", data: { id: "1", meta: { tier: "gold", region: "us" } } },
          { pk: "2", data: { id: "2", meta: { tier: "silver", region: "us" } } },
          { pk: "3", data: { id: "3", meta: { tier: "gold", region: "eu" } } },
        ],
        { schemaVer: 1, runId: 1 },
      ),
    );
    const runJson = (req: QueryRequest) =>
      withTenant(tenantId, (tx) => queryRows(tx, scope, schema, req), { isolation: "repeatable read" });

    const all = await runJson({ sorts: [{ property: "id", direction: "ascending" }] });
    expect(all.results[0]?.meta).toEqual({ tier: "gold", region: "us" }); // round-trips intact

    const gold = await runJson({ filter: { property: "meta", json: { equals: { tier: "gold" } } } });
    expect(gold.results.map((r) => String(r.id)).sort()).toEqual(["1", "3"]); // containment
  });
});
