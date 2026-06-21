# Examples

Two end-to-end projects (Build Plan Phase 7), each declaring a table + sync with `@thirdlayer/sdk`, deployed and run on the platform, then read back through `@thirdlayer/client`. Each source is the **real API when a token is set** (`LINEAR_API_KEY` / `GITHUB_TOKEN`), otherwise a **mock** so tests and token-less runs work — see each example's `src/source.ts`.

- `linear-issues/` — **replace** sync (paginated full snapshot; upstream deletes reconciled away).
- `github-prs/` — **incremental** sync (cursor / `since` deltas, including deletes).
- `hackernews-stories/` — **incremental** sync of **live** Hacker News stories — no key needed, so it's the easiest one to see real data flowing.

Run end-to-end (in-process platform + client):

```bash
npx tsx examples/hackernews-stories/src/run.ts   # live, no credentials
npx tsx examples/linear-issues/src/run.ts        # LINEAR_API_KEY → real, else mock
npx tsx examples/github-prs/src/run.ts           # GITHUB_TOKEN → real, else mock
```

Each also has an `src/example.test.ts` that asserts the full flow (run with `npm test`).
