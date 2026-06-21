import process from "node:process";

/** A row already normalized to the declared `issues` schema. */
export interface NormalizedIssue {
  id: string;
  title: string;
  state: "open" | "in_progress" | "closed";
  assignee: string | null;
  comments: number;
  labels: string[];
  createdAt: string;
  isUrgent: boolean;
}

export interface IssuePage {
  items: NormalizedIssue[];
  /** Opaque cursor for the next page, or null when the snapshot is exhausted. */
  nextCursor: string | null;
}

export interface LinearSource {
  fetchIssues(cursor: string | null): Promise<IssuePage>;
}

// ---------------------------------------------------------------------------
// Mock source (used by tests and when LINEAR_API_KEY is absent)
// ---------------------------------------------------------------------------

let MOCK: NormalizedIssue[] = [
  { id: "ISSUE-1", title: "Login flow breaks on Safari", state: "open", assignee: "Ada", comments: 5, labels: ["bug", "urgent"], createdAt: "2026-01-04T09:00:00Z", isUrgent: true },
  { id: "ISSUE-2", title: "Add dark mode", state: "in_progress", assignee: "Lin", comments: 2, labels: ["feature", "ui"], createdAt: "2026-01-03T12:00:00Z", isUrgent: false },
  { id: "ISSUE-3", title: "Flaky checkout test", state: "open", assignee: null, comments: 9, labels: ["bug", "ci"], createdAt: "2026-01-02T08:30:00Z", isUrgent: false },
  { id: "ISSUE-4", title: "Upgrade Postgres to 16", state: "closed", assignee: "Ada", comments: 1, labels: ["infra"], createdAt: "2026-01-01T15:00:00Z", isUrgent: false },
  { id: "ISSUE-5", title: "Docs: query API examples", state: "open", assignee: "Mo", comments: 0, labels: ["docs"], createdAt: "2026-01-05T10:00:00Z", isUrgent: false },
];

const MOCK_PAGE_SIZE = 2;

export const mockSource: LinearSource = {
  async fetchIssues(cursor) {
    const page = cursor ? Number(cursor) : 1;
    const start = (page - 1) * MOCK_PAGE_SIZE;
    const items = MOCK.slice(start, start + MOCK_PAGE_SIZE);
    const hasNext = start + MOCK_PAGE_SIZE < MOCK.length;
    return { items, nextCursor: hasNext ? String(page + 1) : null };
  },
};

/** Test/demo hooks to simulate the upstream dataset changing between runs. */
export function __upstream(): NormalizedIssue[] {
  return MOCK;
}
export function __setUpstream(next: NormalizedIssue[]): void {
  MOCK = next;
}

// ---------------------------------------------------------------------------
// Real source (Linear GraphQL API)
// ---------------------------------------------------------------------------

const LINEAR_ENDPOINT = "https://api.linear.app/graphql";

const ISSUES_QUERY = `query Issues($after: String) {
  issues(first: 50, after: $after) {
    nodes {
      id
      title
      createdAt
      priority
      state { type }
      assignee { name }
      labels { nodes { name } }
      comments(first: 50) { nodes { id } }
    }
    pageInfo { hasNextPage endCursor }
  }
}`;

interface LinearIssueNode {
  id: string;
  title: string | null;
  createdAt: string;
  priority: number;
  state: { type: string } | null;
  assignee: { name: string } | null;
  labels: { nodes: { name: string }[] };
  comments: { nodes: { id: string }[] };
}

interface LinearResponse {
  data?: { issues: { nodes: LinearIssueNode[]; pageInfo: { hasNextPage: boolean; endCursor: string } } };
  errors?: unknown;
}

// Map Linear's workflow-state type to the declared enum.
function mapState(type: string | undefined): NormalizedIssue["state"] {
  if (type === "started") return "in_progress";
  if (type === "completed" || type === "canceled") return "closed";
  return "open"; // triage / backlog / unstarted
}

export function realLinearSource(apiKey: string): LinearSource {
  return {
    async fetchIssues(cursor) {
      const res = await fetch(LINEAR_ENDPOINT, {
        method: "POST",
        headers: { authorization: apiKey, "content-type": "application/json" },
        body: JSON.stringify({ query: ISSUES_QUERY, variables: { after: cursor } }),
      });
      if (!res.ok) throw new Error(`Linear API ${res.status}: ${await res.text()}`);
      const json = (await res.json()) as LinearResponse;
      if (!json.data) throw new Error(`Linear API error: ${JSON.stringify(json.errors)}`);

      const conn = json.data.issues;
      const items: NormalizedIssue[] = conn.nodes.map((n) => ({
        id: n.id,
        title: n.title ?? "",
        state: mapState(n.state?.type),
        assignee: n.assignee?.name ?? null,
        comments: n.comments.nodes.length,
        labels: n.labels.nodes.map((l) => l.name),
        createdAt: n.createdAt,
        isUrgent: n.priority === 1,
      }));
      return { items, nextCursor: conn.pageInfo.hasNextPage ? conn.pageInfo.endCursor : null };
    },
  };
}

// ---------------------------------------------------------------------------
// Selection: real when LINEAR_API_KEY is set, else mock. Decided lazily (after .env load).
// ---------------------------------------------------------------------------

let cached: LinearSource | undefined;

export function usingRealSource(): boolean {
  return Boolean(process.env.LINEAR_API_KEY);
}

export function getSource(): LinearSource {
  if (!cached) {
    const key = process.env.LINEAR_API_KEY;
    cached = key ? realLinearSource(key) : mockSource;
  }
  return cached;
}
