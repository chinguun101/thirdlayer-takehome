# @thirdlayer/sdk — authoring SDK

The API developers import to declare tables and bind syncs (Spec §3). **Implemented.**

- `field.text/number/boolean/datetime/select/multiSelect/json` → typed `FieldSpec` (row types inferred; `select` infers a union).
- `table(name, { primaryKey, schema })` → typed `TableRef` (validates `primaryKey` ∈ schema and field-name charset).
- `sync(name, { table, mode, schedule, execute })` — `Change` / `SyncResult` contract; schedule = `manual` or an interval (`15m`, `1h`, …).
- `defineProject({ tables, syncs })`, `serializeSchema`, and `compileSchemaValidator` (Zod — schema-on-write).

```ts
import { field, sync, table } from "@thirdlayer/sdk";

const issues = table("issues", {
  primaryKey: "id",
  schema: { id: field.text(), state: field.select(["open", "closed"]), comments: field.number({ indexed: true }) },
});

sync("issues-sync", { table: issues, mode: "replace", schedule: "15m", async execute(state) { /* return { changes, hasMore, nextState } */ } });
```

Writes are permissive (enum fields accept `string`, validated at runtime); reads are strictly typed. Extends `../../tsconfig.base.json`.
