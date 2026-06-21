# Hacker News API — usage (example sync)

> Used by `examples/hackernews-stories/src/source.ts`. No auth, no key. Last updated: 2026-06.

## When we use it
The `hackernews-stories` **incremental** sync pulls new stories.

## Endpoints (base `https://hacker-news.firebaseio.com/v0`)
- `GET /newstories.json` → array of the ~500 newest item ids (descending).
- `GET /item/{id}.json` → an item (story / comment / job / poll).
- `GET /maxitem.json` → the current largest item id.

## Incremental strategy
Item ids increase monotonically, so the cursor is the **highest id seen** (`since`). Each run takes ids `> since` (capped per run), fetches each item, keeps `type === "story"`, and advances `since` to the max id. Upsert-only (stories aren't deleted).

## Mapping → declared `stories` schema
`id = String(id)`, `title`, `by`, `score`, `comments = descendants`, `url` (nullable), `time` = ISO from the unix `time`, `type`.

## Gotchas
- No hard rate limit, but heavy bursts get temporarily blocked.
- Items can be `null` / `deleted` / `dead` — filter them out.

## Source
- https://github.com/HackerNews/API
