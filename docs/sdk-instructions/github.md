# GitHub REST API — usage (example sync)

> Used by `examples/github-prs/src/source.ts`. Real when `GITHUB_TOKEN` is set, or `THIRDLAYER_GITHUB_REAL=1` (unauthenticated, public repos). Last updated: 2026-06.

## When we use it
The `github-prs` **incremental** sync polls pull requests updated since the last run.

## Endpoint & auth
- `GET https://api.github.com/repos/{owner}/{repo}/pulls?state=all&sort=updated&direction=desc&per_page=50&page=N`
- Headers: `Authorization: Bearer <GITHUB_TOKEN>` (optional for public repos), `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28`, `User-Agent: <app>` (**required**).

## Incremental strategy
The pulls list has **no `since` param** (only the Issues API does), so we sort `updated` `desc` and take PRs with `updated_at > since` (the high-water cursor). We paginate within a run (`page`, capped at 5 for the demo) and advance `since` to the max `updated_at` seen. GitHub PRs aren't deleted (they close/merge), so the real source emits **no deletes**.

## Mapping → declared `pullRequests` schema
- `state`: `merged_at` set → `merged`; else `state` (`open`/`closed`).
- `id = String(pr.id)`, plus `number`, `author = user.login`, `draft`, `createdAt`, `updatedAt`.
- The list endpoint omits `additions`/`changed_files` — those need a per-PR GET, so the schema avoids them.

## Gotchas
- The `User-Agent` header is required or GitHub returns `403`.
- Unauthenticated requests are rate-limited to 60/hr.

## Source
- https://docs.github.com/en/rest/pulls/pulls
