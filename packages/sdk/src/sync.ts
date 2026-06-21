import { parseSchedule } from "./schedule.js";
import { registerSync } from "./registry.js";
import type { TableRef, TableSchema, WritableRowOf } from "./table.js";

export type SyncMode = "replace" | "incremental";

/** A single change the platform applies, deduplicated by `key` (the primary key). */
export type Change<T> =
  | { type: "upsert"; key: string; values: T }
  | { type: "delete"; key: string };

/** What `execute` returns for one invocation (Spec §3.3). */
export interface SyncResult<T, S = unknown> {
  changes: Change<T>[];
  /** The platform keeps calling `execute` until this is `false`. */
  hasMore: boolean;
  /** Persisted as the cursor and passed to the next invocation. */
  nextState?: S;
}

export interface SyncConfig<S extends TableSchema, St> {
  table: TableRef<S>;
  mode: SyncMode;
  /** Defaults to `"manual"`. */
  schedule?: string;
  execute: (state: St | undefined) => Promise<SyncResult<WritableRowOf<S>, St>>;
}

/** A declared sync, type-erased for the platform to run. */
export interface SyncRef {
  readonly name: string;
  readonly tableName: string;
  readonly mode: SyncMode;
  readonly schedule: string;
  readonly execute: (
    state: unknown,
  ) => Promise<SyncResult<Record<string, unknown>, unknown>>;
}

/**
 * Declare a sync bound to a table (Spec §3.3). `execute`'s returned `values` are
 * type-checked against the table's row type. The schedule is validated at declare time.
 */
export function sync<S extends TableSchema, St = unknown>(
  name: string,
  config: SyncConfig<S, St>,
): SyncRef {
  const schedule = config.schedule ?? "manual";
  parseSchedule(schedule); // validate now, fail fast at declare time

  const ref: SyncRef = {
    name,
    tableName: config.table.name,
    mode: config.mode,
    schedule,
    execute: config.execute as unknown as SyncRef["execute"],
  };
  registerSync(ref);
  return ref;
}
