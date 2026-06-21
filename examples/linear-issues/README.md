# Example: Linear issues (replace sync)

Declares an `issues` table and a `replace`-mode sync that pulls the full (paginated) issue list and reconciles upstream deletions. Set `LINEAR_API_KEY` in `.env` to sync your real Linear workspace (GraphQL, in [`src/source.ts`](src/source.ts)); without it, a mock source is used. See [`docs/sdk-instructions/linear.md`](../../docs/sdk-instructions/linear.md).

```bash
npx tsx src/run.ts      # or: npm run demo
```

The demo deploys the project, runs the 3-page replace sync, queries open issues (sorted) through the client, updates a row, then simulates an upstream deletion and shows reconciliation. See [`src/example.test.ts`](src/example.test.ts).
