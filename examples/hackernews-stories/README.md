# Example: Hacker News stories (incremental, live by default)

Declares a `stories` table and an `incremental` sync of Hacker News new stories. HN item ids increase monotonically, so the highest id seen is the cursor — each run pulls only newer stories. **No API key needed**, so this runs against the live HN API out of the box.

```bash
npx tsx src/run.ts                         # live Hacker News
THIRDLAYER_HN_REAL=0 npx tsx src/run.ts    # force the mock
```

Source in [`src/source.ts`](src/source.ts) (real `https://hacker-news.firebaseio.com/v0`; mock under Vitest so tests stay offline). See [`docs/sdk-instructions/hackernews.md`](../../docs/sdk-instructions/hackernews.md) and [`src/example.test.ts`](src/example.test.ts).
