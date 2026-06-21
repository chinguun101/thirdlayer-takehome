# Linear API — usage (example sync)

> Distilled from the Linear GraphQL API docs. Used by `examples/linear-issues/src/source.ts` when `LINEAR_API_KEY` is set. Last updated: 2026-06.

## When we use it
The `linear-issues` **replace** sync pulls all issues as a paginated snapshot.

## Endpoint & auth
- `POST https://api.linear.app/graphql`
- Headers: `Authorization: <LINEAR_API_KEY>` (personal API key — the **raw value, not `Bearer`**), `Content-Type: application/json`.

## Query (cursor pagination)
```graphql
issues(first: 50, after: $cursor) {
  nodes { id title createdAt priority state { type } assignee { name }
          labels { nodes { name } } comments(first: 50) { nodes { id } } }
  pageInfo { hasNextPage endCursor }
}
```
Drive pagination with `pageInfo.endCursor` → next `after`.

## Mapping → declared `issues` schema
- `state.type`: `started`→`in_progress`; `completed`/`canceled`→`closed`; else (`triage`/`backlog`/`unstarted`)→`open`.
- `isUrgent = priority === 1`; `labels` = label names; `comments` ≈ count of fetched comment nodes (capped at 50).

## Gotchas
- Personal keys use the **raw** `Authorization` header (no `Bearer`).
- Linear exposes no cheap total comment count — we approximate via the comments connection.

## Source
- https://developers.linear.app/docs/graphql/working-with-the-graphql-api
