import { defineProject, field, sync, table } from "@thirdlayer/sdk";

// 1) Declare a flexible, typed table. The platform creates + owns it on deploy.
const stories = table("demo_stories", {
  primaryKey: "id",
  schema: {
    id: field.text(),
    title: field.text(),
    by: field.text(),
    score: field.number({ indexed: true }),
    url: field.text({ nullable: true }),
    time: field.datetime({ indexed: true }),
  },
});

// 2) A live source — Hacker News, no API key needed.
const HN = "https://hacker-news.firebaseio.com/v0";
interface HnItem {
  id: number;
  type?: string;
  title?: string;
  by?: string;
  score?: number;
  url?: string;
  time?: number;
}

// 3) An incremental sync. HN item ids only increase, so the highest id seen is the cursor:
//    each run fetches the newest stories with a larger id; the platform persists `since`.
const hn = sync("demo-hn", {
  table: stories,
  mode: "incremental",
  schedule: "30s",
  async execute(state: { since?: number } | undefined) {
    const since = state?.since ?? 0;
    const ids = (await (await fetch(`${HN}/newstories.json`)).json()) as number[];
    const fresh = ids.filter((id) => id > since).slice(0, 15);
    const items = await Promise.all(
      fresh.map(async (id) => (await (await fetch(`${HN}/item/${id}.json`)).json()) as HnItem | null),
    );
    const changes = items
      .filter((it): it is HnItem => it != null && it.type === "story")
      .map((it) => ({
        type: "upsert" as const,
        key: String(it.id),
        values: {
          id: String(it.id),
          title: it.title ?? "",
          by: it.by ?? "",
          score: it.score ?? 0,
          url: it.url ?? null,
          time: new Date((it.time ?? 0) * 1000).toISOString(),
        },
      }));
    return { changes, hasMore: false, nextState: { since: fresh.length ? Math.max(since, ...fresh) : since } };
  },
});

export default defineProject({ tables: [stories], syncs: [hn] });
