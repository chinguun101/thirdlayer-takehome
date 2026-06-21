import type { FieldSpec } from "./field.js";
import { registerTable } from "./registry.js";

export type TableSchema = Record<string, FieldSpec>;

/** The strict row type inferred from a declared schema (used on the READ side). */
export type RowOf<S extends TableSchema> = {
  [K in keyof S]: S[K] extends FieldSpec<infer T> ? T : never;
};

/** Collapse a string-literal union (e.g. a `select`) to `string`; leave other types intact. */
type Writable<T> = T | (T extends string ? string : never);

/**
 * The row type accepted on the WRITE side (sync `execute`). Enum/`select` fields accept any
 * `string`, validated at runtime against the declared options (schema-on-write). This lets
 * loosely-typed upstream data (e.g. `i.state: string`) map without casts, matching the
 * take-home's reference sync. Reads use the strict `RowOf`.
 */
export type WritableRowOf<S extends TableSchema> = {
  [K in keyof S]: Writable<RowOf<S>[K]>;
};

export interface TableConfig<S extends TableSchema> {
  /** Field used as the row key; must be a key of `schema`. */
  primaryKey: keyof S & string;
  schema: S;
}

/** A typed handle to a declared table. */
export interface TableRef<S extends TableSchema = TableSchema> {
  readonly name: string;
  readonly primaryKey: string;
  readonly schema: S;
  /** Phantom carrier of the row type; never present at runtime. */
  readonly _row?: RowOf<S>;
}

/**
 * Declare a table with a flexible, typed schema (Spec §3.2). Returns a typed `TableRef`
 * whose row type is inferred from the field builders. Throws at declare time if
 * `primaryKey` is not a field in the schema.
 */
/** Field names must be safe SQL identifiers — they appear in JSONB path expressions / indexes. */
const FIELD_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function table<const S extends TableSchema>(
  name: string,
  config: TableConfig<S>,
): TableRef<S> {
  for (const key of Object.keys(config.schema)) {
    if (!FIELD_NAME_RE.test(key)) {
      throw new Error(
        `table("${name}"): invalid field name "${key}" (must match ${FIELD_NAME_RE.source})`,
      );
    }
  }
  if (!Object.prototype.hasOwnProperty.call(config.schema, config.primaryKey)) {
    throw new Error(
      `table("${name}"): primaryKey "${config.primaryKey}" is not a field in the schema`,
    );
  }
  const ref: TableRef<S> = {
    name,
    primaryKey: config.primaryKey,
    schema: config.schema,
  };
  registerTable(ref);
  return ref;
}
