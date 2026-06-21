import process from "node:process";

/** A pull request normalized to the declared `pullRequests` schema (all from the list endpoint). */
export interface NormalizedPr {
  id: string;
  number: number;
  title: string;
  state: "open" | "closed" | "merged";
  author: string;
  draft: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Incremental cursor: `since` is the high-water `updated_at`; `page`/`maxUpdated` thread a run. */
export interface GhState {
  since?: string;
  page?: number;
  maxUpdated?: string;
}

export interface GithubChanges {
  upserts: NormalizedPr[];
  deletes: string[];
  hasMore: boolean;
  nextState: GhState;
}

export interface GithubSource {
  fetchChanges(state: GhState | undefined): Promise<GithubChanges>;
}

const EPOCH = "1970-01-01T00:00:00Z";

// ---------------------------------------------------------------------------
// Mock source (tests / no real run): scripted delta batches keyed by `since`.
// ---------------------------------------------------------------------------

const MOCK_BATCHES: Record<string, { upserts: NormalizedPr[]; deletes: string[]; next: string }> = {
  [EPOCH]: {
    upserts: [
      { id: "PR-1", number: 1, title: "Add query compiler", state: "open", author: "ada", draft: false, createdAt: "2026-01-02T10:00:00Z", updatedAt: "2026-01-02T10:00:00Z" },
      { id: "PR-2", number: 2, title: "WIP: scheduler", state: "open", author: "lin", draft: true, createdAt: "2026-01-03T11:00:00Z", updatedAt: "2026-01-03T11:00:00Z" },
      { id: "PR-3", number: 3, title: "Fix RLS policy", state: "merged", author: "mo", draft: false, createdAt: "2026-01-01T09:00:00Z", updatedAt: "2026-01-01T12:00:00Z" },
    ],
    deletes: [],
    next: "2026-01-03T11:00:00Z",
  },
  "2026-01-03T11:00:00Z": {
    upserts: [
      { id: "PR-2", number: 2, title: "Add scheduler", state: "merged", author: "lin", draft: false, createdAt: "2026-01-03T11:00:00Z", updatedAt: "2026-01-04T09:00:00Z" },
    ],
    deletes: ["PR-1"],
    next: "2026-01-04T09:00:00Z",
  },
};

export const mockSource: GithubSource = {
  async fetchChanges(state) {
    const since = state?.since ?? EPOCH;
    const batch = MOCK_BATCHES[since] ?? { upserts: [], deletes: [], next: since };
    return { upserts: batch.upserts, deletes: batch.deletes, hasMore: false, nextState: { since: batch.next } };
  },
};

// ---------------------------------------------------------------------------
// Real source (GitHub REST API). Polls newest-updated-first, taking PRs newer than the
// high-water `since`, paginating within a run and advancing `since` to the max seen.
// GitHub PRs aren't deleted (they close/merge), so the real source emits no deletes.
// ---------------------------------------------------------------------------

const GITHUB_API = "https://api.github.com";
const PER_PAGE = 50;
const MAX_PAGES_PER_RUN = 5; // bound the first backfill against a large repo

interface RawPr {
  id: number;
  number: number;
  title: string | null;
  state: string;
  user: { login: string } | null;
  draft?: boolean;
  created_at: string;
  updated_at: string;
  merged_at: string | null;
}

function mapPr(pr: RawPr): NormalizedPr {
  return {
    id: String(pr.id),
    number: pr.number,
    title: pr.title ?? "",
    state: pr.merged_at ? "merged" : pr.state === "closed" ? "closed" : "open",
    author: pr.user?.login ?? "",
    draft: Boolean(pr.draft),
    createdAt: pr.created_at,
    updatedAt: pr.updated_at,
  };
}

export function realGithubSource(token: string, repo: string): GithubSource {
  const [owner, name] = repo.split("/");
  if (!owner || !name) throw new Error(`GITHUB_REPO must be "owner/name", got "${repo}"`);

  return {
    async fetchChanges(state) {
      const since = state?.since ?? EPOCH;
      const page = state?.page ?? 1;
      const maxUpdated = state?.maxUpdated ?? since;

      const url = `${GITHUB_API}/repos/${owner}/${name}/pulls?state=all&sort=updated&direction=desc&per_page=${PER_PAGE}&page=${page}`;
      const headers: Record<string, string> = {
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "thirdlayer-example",
      };
      if (token) headers.authorization = `Bearer ${token}`; // unauthenticated still works for public repos (rate-limited)

      const res = await fetch(url, { headers });
      if (!res.ok) throw new Error(`GitHub API ${res.status}: ${await res.text()}`);
      const prs = (await res.json()) as RawPr[];

      const fresh = prs.filter((pr) => pr.updated_at > since);
      const upserts = fresh.map(mapPr);
      const newMax = upserts.reduce((m, u) => (u.updatedAt > m ? u.updatedAt : m), maxUpdated);

      const last = prs[prs.length - 1];
      const more = prs.length === PER_PAGE && last !== undefined && last.updated_at > since && page < MAX_PAGES_PER_RUN;

      return {
        upserts,
        deletes: [],
        hasMore: more,
        nextState: more ? { since, page: page + 1, maxUpdated: newMax } : { since: newMax },
      };
    },
  };
}

// ---------------------------------------------------------------------------
// Selection: real when GITHUB_TOKEN is set, or when THIRDLAYER_GITHUB_REAL=1 (unauthenticated,
// for public repos). Otherwise the mock. Decided lazily, after .env load.
// ---------------------------------------------------------------------------

let cached: GithubSource | undefined;

export function usingRealSource(): boolean {
  return Boolean(process.env.GITHUB_TOKEN || process.env.THIRDLAYER_GITHUB_REAL === "1");
}

export function getSource(): GithubSource {
  if (!cached) {
    const repo = process.env.GITHUB_REPO ?? "honojs/hono";
    cached = usingRealSource() ? realGithubSource(process.env.GITHUB_TOKEN ?? "", repo) : mockSource;
  }
  return cached;
}
