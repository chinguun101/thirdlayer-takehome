# Example: GitHub pull requests (incremental sync)

Declares a `pullRequests` table and an `incremental`-mode sync that fetches PR changes since a high-water `updated_at` cursor. Set `GITHUB_TOKEN` (and optionally `GITHUB_REPO=owner/name`) to sync a real repo (REST, in [`src/source.ts`](src/source.ts)); or `THIRDLAYER_GITHUB_REAL=1` for an unauthenticated public-repo run. Without either, a mock source is used (which also demonstrates the delete path). See [`docs/sdk-instructions/github.md`](../../docs/sdk-instructions/github.md).

```bash
npx tsx src/run.ts      # or: npm run demo
```

The demo runs the sync twice: batch 1 ingests three PRs; batch 2 (resumed from the persisted cursor) updates one and deletes another. See [`src/example.test.ts`](src/example.test.ts).
