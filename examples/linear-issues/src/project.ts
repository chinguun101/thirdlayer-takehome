import { defineProject, field, sync, table } from "@thirdlayer/sdk";
import { getSource } from "./source.js";

// Test/demo hooks for the mock upstream (no-ops against the real Linear source).
export { __setUpstream, __upstream, usingRealSource } from "./source.js";

export const issues = table("issues", {
  primaryKey: "id",
  schema: {
    id: field.text(),
    title: field.text(),
    state: field.select(["open", "in_progress", "closed"]),
    assignee: field.text({ nullable: true }),
    comments: field.number({ indexed: true }),
    labels: field.multiSelect(),
    createdAt: field.datetime({ indexed: true }),
    isUrgent: field.boolean(),
  },
});

/**
 * Replace sync of Linear issues. The source is real Linear (GraphQL) when LINEAR_API_KEY is
 * set, otherwise a mock — same `execute` either way. Cursor pagination is driven across
 * invocations via `state.cursor` (GraphQL `endCursor` for real, page number for mock); the
 * platform reconciles rows no longer present in the snapshot.
 */
export const linearIssuesSync = sync("linear-issues", {
  table: issues,
  mode: "replace",
  schedule: "15m",
  async execute(state: { cursor?: string } | undefined) {
    const { items, nextCursor } = await getSource().fetchIssues(state?.cursor ?? null);
    return {
      changes: items.map((i) => ({ type: "upsert" as const, key: i.id, values: i })),
      hasMore: nextCursor !== null,
      nextState: nextCursor ? { cursor: nextCursor } : undefined,
    };
  },
});

export const project = defineProject({ tables: [issues], syncs: [linearIssuesSync] });
