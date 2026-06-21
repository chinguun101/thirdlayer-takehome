# Nango patterns — what to adopt (prior-art notes)

> Concrete, source-verified implementation details from Nango (the closest analog to ThirdLayer), with what to **adopt**, **adapt**, or note as a **difference**. Not a dependency — a reference distilled from reading the source.
> Sources: [`runner-sdk/models.d.ts`](https://github.com/NangoHQ/nango/blob/master/packages/runner-sdk/models.d.ts), [`runner-sdk/lib/paginate.service.ts`](https://github.com/NangoHQ/nango/blob/master/packages/runner-sdk/lib/paginate.service.ts), [Functions SDK reference](https://docs.nango.dev/reference/functions), [Detecting deletes guide](https://docs.nango.dev/guides/syncs/detecting-deletes).

## 1. Sync definition (`createSync`)

```ts
createSync({
  description, version, frequency: 'every hour', autoStart: true,
  models: { GithubIssue: zodSchema },     // output record shape, validated (Zod)
  checkpoint: z.object({ cursor: z.string() }),  // typed resumable state
  exec: async (nango) => { /* ... */ },
  onWebhook, webhookSubscriptions,
})
```

- **Models are Zod schemas** validated at the boundary → matches our schema-on-write validation (Spec §4.6). **Adopt:** define field/record validation with Zod.
- `frequency` is human-readable (`'every 1 minute'`, `'every 2 days'`) → our `schedule`.

## 2. Checkpoints = our cursor/state (validated by Zod)

Nango **replaced** the old single `lastSyncDate` cursor with a **typed checkpoint object**:

- `getCheckpoint()` → returns `null` on first run or after reset.
- `saveCheckpoint(cp)` → "**call after processing each batch** to enable resumption if the sync fails."
- `clearCheckpoint()` → "at the **end of a full sync** so the next run starts from the first page" (auto-cleared on `reset: true`).

**Adopt:** this validates our `state → { nextState }` design exactly. Two concrete refinements: (a) **type/validate the cursor with Zod** (Nango defines a `checkpoint` schema); (b) **persist the cursor per page** inside the apply transaction (we already do in §4.3) — same as "saveCheckpoint after each batch." Clear/reset the cursor at the end of a `replace` run.

## 3. The `paginate()` helper (declarative, 3 strategies)

`nango.paginate<T>(config): AsyncGenerator<T[]>` — used as `for await (const page of nango.paginate(cfg))`. Config (`ProxyConfiguration.paginate`) is one of:

| Type | Required fields | Terminates when |
|---|---|---|
| `cursor` | `cursor_path_in_response`, `cursor_name_in_request`, `limit_name_in_request` | response page empty, **or** cursor absent/empty (trimmed) |
| `link` | `link_rel_in_response_header` **or** `link_path_in_response_body` | no next link, **or** link equals previous (loop guard) |
| `offset` | `offset_name_in_request` (+ `offset_start_value`, `offset_calculation_method: per-page \| by-response-size`) | empty page, **or** `page.length < limit` |

Common: `response_path` (dot-notation via lodash `get`), `limit`, `on_page({ nextPageParam, response })`. Params go in the query for GET/DELETE, in the body for POST/PUT/PATCH. Pre-configured per provider in `providers.yaml`.

**Adapt (optional SDK ergonomics):** our `execute(state)` contract has the developer drive pagination via `state` — more explicit and testable. We *could* additionally ship a Nango-style declarative `paginate()` helper for the common cursor/link/offset cases to cut boilerplate in example syncs. At minimum, **steal the termination rules** (empty page, short page `< limit`, absent/repeated cursor/link) and the **repeated-link loop guard** for our example syncs.

## 4. Persisting records

- **`batchSave(records, model)`** — upsert; "each record needs a unique `id` used to dedupe." → our upsert-by-PK (Spec §4.3). Saves are **batched** (internal `batchSize`).
- **`batchUpdate(records, model)`** — **deep merge** into existing record; **arrays are replaced wholesale, not merged**; fields absent from the update are left unchanged. → adopt these exact semantics for our API `PATCH`/partial `jsonb_set` updates (Spec §6, D2).
- **`batchDelete([{id}], model)`** — **soft delete** by id (see §5).
- **`setMergingStrategy({ strategy: 'ignore_if_modified_after' | 'override' })`** — lets a sync avoid clobbering records modified more recently. → a ready-made **conflict policy** for the sync-write vs. API-write race (our D2 lost-update concern): default `override`, offer `ignore_if_modified_after`.
- `getRecordsByIds(ids, model)` for granular read-then-write.

## 5. Delete detection (and a design upgrade for us)

Two mechanisms:

- **Explicit (incremental):** `batchDelete([{id}], model)` — the script marks deletes it learned from the source.
- **Automatic (full refresh):** `trackDeletesStart(model)` before fetching → `batchSave(...)` everything → `trackDeletesEnd(model)`. Nango **diffs the id-set that existed before the window against what was saved in the window, and marks the difference deleted.**

Two things to take:

1. **Caveat to adopt verbatim:** *"Only use within syncs that fetch the **complete** dataset… If your sync fails or doesn't fetch the complete dataset, **avoid calling trackDeletesEnd** as it may cause false deletions."* → For us: **only run the replace reconciliation sweep after a run completes through the final page** (a failed/partial run must not delete). This sharpens Spec §4.4.
2. **Soft delete, not hard delete (design upgrade):** Nango marks records `_metadata.deleted = true` and **keeps the last-known payload** so consumers can react to the deletion event; permanent removal is a separate **"record pruning"** step (for cost/compliance). ThirdLayer **uses a soft delete** (`deleted_at timestamptz`, filtered from reads, pruned by a separate retention job) — now applied across the spec and `0001_init.sql`: it preserves deletion *events*, aids auditability/recovery from a buggy sync (DDIA Ch 11 immutability), and enables CDC-out later. Trade-off: storage + every read/query must filter `deleted_at IS NULL`.

Our `last_seen_run` watermark sweep is the same idea as Nango's windowed diff, implemented with one column + one statement (no need to hold a "before" id-set) — keep it, but make the sweep a **soft** delete and gate it on run completion.

## 6. Execution niceties worth borrowing

- **Lease primitive:** `tryAcquireLock({ key, ttlMs })` / `releaseLock({ key })` — Nango exposes a TTL lease to scripts. Validates our lease-based mutual exclusion (Spec §4.2 / Rationale E1); the TTL is the lease expiry.
- **HTTP retries:** built-in exponential backoff (first 3000ms, doubling, capped at 10 min); retried statuses `401`/`429`/`5xx` plus a `retryOn` override; `401` retried once to allow a credential refresh. → sensible defaults for the proxy/source calls in example syncs.
- **Pre-included libs in scripts:** `zod`, `node:crypto`, `node:url`; no third-party imports. A reasonable sandbox stance to mirror if we ever run untrusted sync code (Spec §9).

## Summary

| Area | We already do | Adopt from Nango |
|---|---|---|
| State | `state → { nextState }`, per-page persist | Type the cursor with **Zod**; clear on replace completion |
| Pagination | dev drives via `state` | Optional declarative `paginate()` helper; copy termination rules + link loop-guard |
| Apply | upsert/delete by PK | `batchUpdate` deep-merge semantics (arrays replaced); merging strategy as conflict policy |
| Deletes | `last_seen_run` sweep, final page | **Soft delete** + **gate sweep on run completion** + separate pruning |
| Locking | `FOR UPDATE SKIP LOCKED` + fencing | TTL lease framing (`tryAcquireLock`) |
