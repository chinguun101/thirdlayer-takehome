import type { TableRef } from "./table.js";
import type { SyncRef } from "./sync.js";

// Module-level registry: tables and syncs auto-register when declared (on import), so a
// project module can be loaded and its declarations collected without an explicit manifest.
const tables = new Map<string, TableRef>();
const syncs = new Map<string, SyncRef>();

export function registerTable(t: TableRef): void {
  if (tables.has(t.name)) throw new Error(`Duplicate table declared: "${t.name}"`);
  tables.set(t.name, t);
}

export function registerSync(s: SyncRef): void {
  if (syncs.has(s.name)) throw new Error(`Duplicate sync declared: "${s.name}"`);
  syncs.set(s.name, s);
}

export function registeredTables(): TableRef[] {
  return [...tables.values()];
}

export function registeredSyncs(): SyncRef[] {
  return [...syncs.values()];
}

/** Clear the registry. Primarily for tests that declare tables/syncs repeatedly. */
export function resetRegistry(): void {
  tables.clear();
  syncs.clear();
}
