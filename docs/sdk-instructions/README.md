# SDK / Tool Instructions

Per-tool usage guides that tell agents (and humans) how to use each dependency **the way its vendor intends** — distilled from official docs / `llms.txt`. This is the repo-local equivalent of a "vendor skill."

## Why

Coding agents use a library best when given concise, correct, project-specific conventions. Rather than rely on training-data memory (which drifts across versions), we capture each tool's current usage here and reference it from `../../CLAUDE.md`.

## How to add a tool

1. Copy `_TEMPLATE.md` to `<tool>.md` (e.g. `drizzle.md`).
2. Fetch the vendor's agent docs — most now publish `llms.txt` / `llms-full.txt` (e.g. `https://<vendor>/llms.txt`) or maintain official docs. Distill only the parts we actually use; link the exact source pages.
3. Pin the version we depend on, and note version-specific gotchas.
4. Link the new file from `CLAUDE.md` → **Conventions**.
5. Keep it short and current — refresh when we bump the tool's major version.

## Coverage

- [x] `postgres.md` — the one fixed dependency (worked example)
- [x] ORM / query layer — **none**: raw `pg` + hand-written parameterized SQL (see `postgres.md` and the decision log in the root README)
- [x] HTTP framework — **Hono** (+ `@hono/node-server`); conventions captured in `CLAUDE.md`
- [x] Validation — **Zod**, compiled from the declared schema (`packages/sdk/src/validate.ts`)
- [x] Test runner — **Vitest** against a real Postgres (`CLAUDE.md` → Conventions)
- [x] Source SDKs — `linear.md` (GraphQL) + `github.md` (REST); examples use the real API when a token is set, else a mock (`examples/*/src/source.ts`)

> A dedicated `nango-patterns.md` captures the prior-art sync patterns we adopted.

## Related

Official vendor **MCP servers** (GitHub, Linear, Slack; DB vendors like Prisma/Supabase/Neon) and installable **skills** are added via **Settings → Capabilities** — they complement these docs but aren't committed to the repo. If you add one, still drop a short `<tool>.md` here so the conventions are version-pinned and reviewable.
