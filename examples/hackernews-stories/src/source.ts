import process from "node:process";

/** A Hacker News story normalized to the declared `stories` schema. */
export interface Story {
  id: string;
  title: string;
  by: string;
  score: number;
  comments: number;
  url: string | null;
  time: string; // ISO-8601
  type: string;
}

/** Incremental cursor: `since` is the highest HN item id processed so far. */
export interface HnState {
  since?: number;
}

export interface HnChanges {
  upserts: Story[];
  hasMore: boolean;
  nextState: HnState;
}

export interface HnSource {
  fetchChanges(state: HnState | undefined): Promise<HnChanges>;
}

// ---------------------------------------------------------------------------
// Mock source (used under Vitest so tests stay hermetic).
// ---------------------------------------------------------------------------

const MOCK_BATCHES: Record<number, { upserts: Story[]; next: number }> = {
  0: {
    upserts: [
      { id: "100", title: "Show HN: ThirdLayer — a flexible-table sync platform", by: "ada", score: 120, comments: 30, url: "https://example.com/a", time: "2026-06-20T10:00:00Z", type: "story" },
      { id: "101", title: "Postgres JSONB indexing tips", by: "lin", score: 80, comments: 10, url: null, time: "2026-06-20T09:00:00Z", type: "story" },
      { id: "102", title: "Change Data Capture, explained", by: "mo", score: 200, comments: 50, url: "https://example.com/c", time: "2026-06-20T08:00:00Z", type: "story" },
    ],
    next: 102,
  },
  102: {
    upserts: [
      { id: "103", title: "Keyset pagination beats OFFSET", by: "kim", score: 60, comments: 5, url: "https://example.com/d", time: "2026-06-20T11:00:00Z", type: "story" },
    ],
    next: 103,
  },
};

export const mockSource: HnSource = {
  async fetchChanges(state) {
    const since = state?.since ?? 0;
    const batch = MOCK_BATCHES[since] ?? { upserts: [], next: since };
    return { upserts: batch.upserts, hasMore: false, nextState: { since: batch.next } };
  },
};

// ---------------------------------------------------------------------------
// Real source (Hacker News Firebase API — no auth, no key).
// New item ids are monotonically increasing, so the highest id we've seen is a clean
// incremental cursor: each run takes the newest stories with id > since.
// ---------------------------------------------------------------------------

const HN_API = "https://hacker-news.firebaseio.com/v0";
const MAX_ITEMS_PER_RUN = 25; // bound the per-run fan-out of item fetches

interface HnItem {
  id: number;
  type?: string;
  title?: string;
  by?: string;
  score?: number;
  descendants?: number;
  url?: string;
  time?: number; // unix seconds
  deleted?: boolean;
  dead?: boolean;
}

function mapItem(it: HnItem): Story {
  return {
    id: String(it.id),
    title: it.title ?? "",
    by: it.by ?? "",
    score: it.score ?? 0,
    comments: it.descendants ?? 0,
    url: it.url ?? null,
    time: new Date((it.time ?? 0) * 1000).toISOString(),
    type: it.type ?? "story",
  };
}

export const realSource: HnSource = {
  async fetchChanges(state) {
    const since = state?.since ?? 0;

    const listRes = await fetch(`${HN_API}/newstories.json`);
    if (!listRes.ok) throw new Error(`HN API ${listRes.status}: ${await listRes.text()}`);
    const ids = ((await listRes.json()) as number[]) ?? [];

    const fresh = ids.filter((id) => id > since).slice(0, MAX_ITEMS_PER_RUN);
    const items = await Promise.all(
      fresh.map(async (id) => {
        const r = await fetch(`${HN_API}/item/${id}.json`);
        return r.ok ? ((await r.json()) as HnItem | null) : null;
      }),
    );

    const upserts = items
      .filter((it): it is HnItem => it !== null && !it.deleted && !it.dead && it.type === "story")
      .map(mapItem);

    const nextSince = fresh.length ? Math.max(since, ...fresh) : since;
    return { upserts, hasMore: false, nextState: { since: nextSince } };
  },
};

// ---------------------------------------------------------------------------
// Selection: HN needs no credentials, so the real source is the default — except under
// Vitest, where we use the mock to keep tests offline. Force the mock with THIRDLAYER_HN_REAL=0.
// ---------------------------------------------------------------------------

let cached: HnSource | undefined;

export function usingRealSource(): boolean {
  if (process.env.VITEST) return false;
  return process.env.THIRDLAYER_HN_REAL !== "0";
}

export function getSource(): HnSource {
  if (!cached) cached = usingRealSource() ? realSource : mockSource;
  return cached;
}
