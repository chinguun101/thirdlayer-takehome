import type { SerializedSchema } from "@thirdlayer/sdk";
import type { PoolClient } from "../db/index.js";
import type { RowScope } from "../repo/rows.js";
import { fillReadDefaults, scalarFieldExpr } from "../schema/sql.js";
import { decodeCursor, encodeCursor } from "./cursor.js";
import { Params, QueryError, compileFilter, type FilterNode } from "./filter.js";

export interface SortSpec {
  property: string;
  direction: "ascending" | "descending";
}

export interface QueryRequest {
  filter?: FilterNode;
  sorts?: SortSpec[];
  page_size?: number;
  start_cursor?: string;
}

export interface QueryResponse {
  results: Record<string, unknown>[];
  has_more: boolean;
  next_cursor: string | null;
}

export interface OrderCol {
  expr: string;
  property: string;
  asc: boolean;
  isPk: boolean;
}

export interface BuiltQuery {
  sql: string;
  params: unknown[];
  pageSize: number;
  orderCols: OrderCol[];
}

const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;

/**
 * Assemble the parameterized SELECT (tenant/table scope + filter + keyset + order + limit+1).
 * Shared by `queryRows` and the EXPLAIN endpoint so they compile byte-for-byte identically.
 */
export function buildQuery(scope: RowScope, schema: SerializedSchema, req: QueryRequest): BuiltQuery {
  const params = new Params();
  const where = [
    `tenant_id = ${params.add(scope.tenantId)}`,
    `table_id = ${params.add(scope.tableId)}`,
    "deleted_at IS NULL",
  ];

  if (req.filter) where.push(compileFilter(req.filter, schema, params));

  const orderCols = buildOrderCols(req.sorts ?? [], schema);

  if (req.start_cursor !== undefined) {
    const cursorVals = decodeCursor(req.start_cursor);
    if (cursorVals.length !== orderCols.length) {
      throw new QueryError("start_cursor does not match the current sort");
    }
    where.push(keysetPredicate(orderCols, cursorVals, params));
  }

  const pageSize = pageSizeOf(req.page_size);
  const orderBy = orderCols.map((c) => `${c.expr} ${c.asc ? "ASC" : "DESC"}`).join(", ");
  const limit = params.add(pageSize + 1); // +1 to detect has_more
  const sql = `SELECT pk, data FROM rows WHERE ${where.join(" AND ")} ORDER BY ${orderBy} LIMIT ${limit}`;
  return { sql, params: params.values, pageSize, orderCols };
}

/**
 * Run a filtered, sorted, keyset-paginated query (Spec §6). Always tenant+table-scoped and
 * live-only; fully parameterized; sort tuples end in `pk` for stable pagination. Caller runs
 * this under REPEATABLE READ so a multi-row read never sees a half-applied sync (Rationale D1).
 */
export async function queryRows(
  tx: PoolClient,
  scope: RowScope,
  schema: SerializedSchema,
  req: QueryRequest,
): Promise<QueryResponse> {
  const { sql, params, pageSize, orderCols } = buildQuery(scope, schema, req);
  const res = await tx.query<{ pk: string; data: Record<string, unknown> }>(sql, params);
  const hasMore = res.rows.length > pageSize;
  const page = hasMore ? res.rows.slice(0, pageSize) : res.rows;

  const results = page.map((r) => fillReadDefaults(r.data, schema));
  let nextCursor: string | null = null;
  const last = page[page.length - 1];
  if (hasMore && last) {
    nextCursor = encodeCursor(
      orderCols.map((c) => (c.isPk ? last.pk : (last.data[c.property] ?? null))),
    );
  }
  return { results, has_more: hasMore, next_cursor: nextCursor };
}

function buildOrderCols(sorts: SortSpec[], schema: SerializedSchema): OrderCol[] {
  const cols: OrderCol[] = sorts.map((s) => {
    const spec = schema[s.property];
    if (!spec) throw new QueryError(`unknown sort property "${s.property}"`);
    if (spec.type === "multiSelect" || spec.type === "json") {
      throw new QueryError(`cannot sort by "${s.property}" (${spec.type})`);
    }
    if (s.direction !== "ascending" && s.direction !== "descending") {
      throw new QueryError(`sort direction must be "ascending" or "descending"`);
    }
    return {
      expr: scalarFieldExpr(spec.type, s.property),
      property: s.property,
      asc: s.direction === "ascending",
      isPk: false,
    };
  });
  // Stable tiebreaker: pk ascending always closes the sort tuple.
  cols.push({ expr: "pk", property: "__pk__", asc: true, isPk: true });
  return cols;
}

/** Lexicographic "strictly after the cursor row" predicate, supporting mixed sort directions. */
function keysetPredicate(orderCols: OrderCol[], cursorVals: unknown[], params: Params): string {
  const ors: string[] = [];
  for (let i = 0; i < orderCols.length; i++) {
    const colI = orderCols[i]!;
    const ands: string[] = [];
    for (let j = 0; j < i; j++) {
      const colJ = orderCols[j]!;
      ands.push(`${colJ.expr} = ${params.add(cursorVals[j])}`);
    }
    ands.push(`${colI.expr} ${colI.asc ? ">" : "<"} ${params.add(cursorVals[i])}`);
    ors.push(`(${ands.join(" AND ")})`);
  }
  return `(${ors.join(" OR ")})`;
}

function pageSizeOf(requested: number | undefined): number {
  if (requested === undefined) return DEFAULT_PAGE_SIZE;
  if (typeof requested !== "number" || !Number.isInteger(requested) || requested < 1) {
    throw new QueryError("page_size must be a positive integer");
  }
  return Math.min(requested, MAX_PAGE_SIZE);
}
