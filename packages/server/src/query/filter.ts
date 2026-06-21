import type { FieldType, SerializedSchema } from "@thirdlayer/sdk";
import { scalarFieldExpr } from "../schema/sql.js";

/** A bad query request → maps to HTTP 400. */
export class QueryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QueryError";
  }
}

/** Accumulates bound parameters and hands out `$N` placeholders — nothing is ever interpolated. */
export class Params {
  readonly values: unknown[] = [];
  add(value: unknown): string {
    this.values.push(value);
    return `$${this.values.length}`;
  }
}

export type FilterNode =
  | { and: FilterNode[] }
  | { or: FilterNode[] }
  | ({ property: string } & Record<string, unknown>);

// Field type → the type-op key used in a leaf condition (Notion-style; boolean → "checkbox").
const TYPE_OP: Record<FieldType, string> = {
  text: "text",
  number: "number",
  boolean: "checkbox",
  datetime: "datetime",
  select: "select",
  multiSelect: "multiSelect",
  json: "json",
};

/** Compile a filter tree to a parameterized SQL boolean expression. */
export function compileFilter(node: FilterNode, schema: SerializedSchema, params: Params): string {
  if (node && typeof node === "object" && "and" in node) {
    return compound((node as { and: FilterNode[] }).and, "AND", "TRUE", schema, params);
  }
  if (node && typeof node === "object" && "or" in node) {
    return compound((node as { or: FilterNode[] }).or, "OR", "FALSE", schema, params);
  }
  return compileLeaf(node as { property: string } & Record<string, unknown>, schema, params);
}

function compound(
  arr: FilterNode[],
  joiner: "AND" | "OR",
  empty: string,
  schema: SerializedSchema,
  params: Params,
): string {
  if (!Array.isArray(arr)) throw new QueryError(`"${joiner.toLowerCase()}" must be an array`);
  if (arr.length === 0) return empty;
  return `(${arr.map((c) => compileFilter(c, schema, params)).join(` ${joiner} `)})`;
}

function compileLeaf(
  leaf: { property: string } & Record<string, unknown>,
  schema: SerializedSchema,
  params: Params,
): string {
  if (typeof leaf?.property !== "string") {
    throw new QueryError("filter leaf requires a string 'property'");
  }
  const spec = schema[leaf.property];
  if (!spec) throw new QueryError(`unknown property "${leaf.property}"`);

  const opKey = TYPE_OP[spec.type];
  const cond = leaf[opKey];
  if (cond === null || typeof cond !== "object") {
    throw new QueryError(`property "${leaf.property}" (${spec.type}) expects a "${opKey}" condition`);
  }
  const opNames = Object.keys(cond);
  if (opNames.length !== 1) {
    throw new QueryError(`condition for "${leaf.property}" must name exactly one operator`);
  }
  const op = opNames[0]!;
  const value = (cond as Record<string, unknown>)[op];

  switch (spec.type) {
    case "text":
      return compileText(leaf.property, op, value, params);
    case "select":
      return compileEnumLike("select", leaf.property, op, value, params);
    case "datetime":
      return compileDatetime(leaf.property, op, value, params);
    case "number":
      return compileNumber(leaf.property, op, value, params);
    case "boolean":
      return compileBoolean(leaf.property, op, value, params);
    case "multiSelect":
      return compileMultiSelect(leaf.property, op, value, params);
    case "json":
      return compileJson(leaf.property, op, value, params);
  }
}

function compileText(prop: string, op: string, value: unknown, params: Params): string {
  const e = scalarFieldExpr("text", prop);
  switch (op) {
    case "equals":
      return `${e} = ${params.add(reqString(value))}`;
    case "not_equals":
      return `${e} IS DISTINCT FROM ${params.add(reqString(value))}`;
    case "contains":
      return `strpos(lower(${e}), lower(${params.add(reqString(value))})) > 0`;
    case "starts_with": {
      const p = params.add(reqString(value));
      return `left(lower(${e}), char_length(${p})) = lower(${p})`;
    }
    case "in":
      return `${e} = ANY(${params.add(reqStringArray(value))}::text[])`;
    case "is_empty":
      return reqBoolean(value)
        ? `(${e} IS NULL OR ${e} = '')`
        : `(${e} IS NOT NULL AND ${e} <> '')`;
    default:
      throw new QueryError(`unsupported text operator "${op}"`);
  }
}

function compileEnumLike(type: "select", prop: string, op: string, value: unknown, params: Params): string {
  const e = scalarFieldExpr(type, prop);
  switch (op) {
    case "equals":
      return `${e} = ${params.add(reqString(value))}`;
    case "in":
      return `${e} = ANY(${params.add(reqStringArray(value))}::text[])`;
    default:
      throw new QueryError(`unsupported ${type} operator "${op}"`);
  }
}

function compileDatetime(prop: string, op: string, value: unknown, params: Params): string {
  const e = scalarFieldExpr("datetime", prop); // text comparison of ISO-8601
  const cmp: Record<string, string> = {
    equals: "=",
    before: "<",
    after: ">",
    on_or_before: "<=",
    on_or_after: ">=",
  };
  const sqlOp = cmp[op];
  if (!sqlOp) throw new QueryError(`unsupported datetime operator "${op}"`);
  return `${e} ${sqlOp} ${params.add(reqString(value))}`;
}

function compileNumber(prop: string, op: string, value: unknown, params: Params): string {
  const e = scalarFieldExpr("number", prop);
  const cmp: Record<string, string> = { equals: "=", gt: ">", gte: ">=", lt: "<", lte: "<=" };
  if (op === "in") return `${e} = ANY(${params.add(reqNumberArray(value))}::numeric[])`;
  const sqlOp = cmp[op];
  if (!sqlOp) throw new QueryError(`unsupported number operator "${op}"`);
  return `${e} ${sqlOp} ${params.add(reqNumber(value))}`;
}

function compileBoolean(prop: string, op: string, value: unknown, params: Params): string {
  const e = scalarFieldExpr("boolean", prop);
  if (op !== "equals") throw new QueryError(`unsupported checkbox operator "${op}"`);
  return `${e} = ${params.add(reqBoolean(value))}`;
}

function compileMultiSelect(prop: string, op: string, value: unknown, params: Params): string {
  // Containment uses the GIN(jsonb_path_ops) index: data @> '{"prop":[...]}'.
  const contains = (vals: string[]) =>
    `data @> ${params.add(JSON.stringify({ [prop]: vals }))}::jsonb`;
  switch (op) {
    case "contains":
      return contains([reqString(value)]);
    case "contains_all": {
      const vs = reqStringArray(value);
      return vs.length === 0 ? "TRUE" : contains(vs);
    }
    case "contains_any": {
      const vs = reqStringArray(value);
      if (vs.length === 0) return "FALSE";
      return `(${vs.map((v) => contains([v])).join(" OR ")})`;
    }
    default:
      throw new QueryError(`unsupported multiSelect operator "${op}"`);
  }
}

function compileJson(prop: string, op: string, value: unknown, params: Params): string {
  if (op !== "equals") throw new QueryError(`unsupported json operator "${op}"`);
  return `data @> ${params.add(JSON.stringify({ [prop]: value }))}::jsonb`;
}

function reqString(v: unknown): string {
  if (typeof v !== "string") throw new QueryError(`expected a string value, got ${typeof v}`);
  return v;
}
function reqNumber(v: unknown): number {
  if (typeof v !== "number" || !Number.isFinite(v)) throw new QueryError("expected a number value");
  return v;
}
function reqBoolean(v: unknown): boolean {
  if (typeof v !== "boolean") throw new QueryError("expected a boolean value");
  return v;
}
function reqStringArray(v: unknown): string[] {
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) {
    throw new QueryError("expected an array of strings");
  }
  return v as string[];
}
function reqNumberArray(v: unknown): number[] {
  if (!Array.isArray(v) || v.some((x) => typeof x !== "number" || !Number.isFinite(x))) {
    throw new QueryError("expected an array of numbers");
  }
  return v as number[];
}
