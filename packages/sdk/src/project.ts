import type { FieldType } from "./field.js";
import { registeredSyncs, registeredTables } from "./registry.js";
import type { SyncRef } from "./sync.js";
import type { TableRef, TableSchema } from "./table.js";

/** The serialized form of a field, stored in `table_definitions.schema` (Spec §2.2). */
export interface SerializedField {
  type: FieldType;
  nullable: boolean;
  indexed: boolean;
  options?: string[];
  default?: unknown;
}
export type SerializedSchema = Record<string, SerializedField>;

/** Serialize a declared schema to the plain JSON metadata shape the platform persists. */
export function serializeSchema(schema: TableSchema): SerializedSchema {
  const out: SerializedSchema = {};
  for (const [name, spec] of Object.entries(schema)) {
    const f: SerializedField = {
      type: spec.type,
      nullable: spec.nullable,
      indexed: spec.indexed,
    };
    if (spec.options) f.options = [...spec.options];
    if (spec.default !== undefined) f.default = spec.default;
    out[name] = f;
  }
  return out;
}

export interface Project {
  tables: TableRef[];
  syncs: SyncRef[];
}

/**
 * Collect a project's tables and syncs. With no arguments, returns everything declared via
 * `table()` / `sync()` (auto-registry). Pass explicit lists to be unambiguous. Validates
 * that every sync references a declared table.
 */
export function defineProject(p?: { tables?: TableRef[]; syncs?: SyncRef[] }): Project {
  const tables = p?.tables ?? registeredTables();
  const syncs = p?.syncs ?? registeredSyncs();

  const tableNames = new Set(tables.map((t) => t.name));
  for (const s of syncs) {
    if (!tableNames.has(s.tableName)) {
      throw new Error(`sync("${s.name}") references unknown table "${s.tableName}"`);
    }
  }
  return { tables, syncs };
}
