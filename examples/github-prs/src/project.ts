import { defineProject, field, sync, table } from "@thirdlayer/sdk";
import { getSource, type GhState } from "./source.js";

export { usingRealSource } from "./source.js";

export const pullRequests = table("pullRequests", {
  primaryKey: "id",
  schema: {
    id: field.text(),
    number: field.number({ indexed: true }),
    title: field.text(),
    state: field.select(["open", "closed", "merged"]),
    author: field.text(),
    draft: field.boolean(),
    createdAt: field.datetime({ indexed: true }),
    updatedAt: field.datetime({ indexed: true }),
  },
});

/**
 * Incremental sync of GitHub pull requests. The source is real GitHub (REST) when
 * GITHUB_TOKEN is set (or THIRDLAYER_GITHUB_REAL=1 for public repos), otherwise a mock — same
 * `execute`. The cursor (`since` = high-water `updated_at`) is persisted across scheduled runs;
 * within a run the source paginates and advances `since` to the newest record it saw.
 */
export const githubPrsSync = sync("github-prs", {
  table: pullRequests,
  mode: "incremental",
  schedule: "5m",
  async execute(state: GhState | undefined) {
    const { upserts, deletes, hasMore, nextState } = await getSource().fetchChanges(state);
    return {
      changes: [
        ...upserts.map((pr) => ({ type: "upsert" as const, key: pr.id, values: pr })),
        ...deletes.map((id) => ({ type: "delete" as const, key: id })),
      ],
      hasMore,
      nextState,
    };
  },
});

export const project = defineProject({ tables: [pullRequests], syncs: [githubPrsSync] });
