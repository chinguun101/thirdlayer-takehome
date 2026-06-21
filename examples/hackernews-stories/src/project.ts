import { defineProject, field, sync, table } from "@thirdlayer/sdk";
import { getSource, type HnState } from "./source.js";

export { usingRealSource } from "./source.js";

export const stories = table("stories", {
  primaryKey: "id",
  schema: {
    id: field.text(),
    title: field.text(),
    by: field.text(),
    score: field.number({ indexed: true }),
    comments: field.number(),
    url: field.text({ nullable: true }),
    time: field.datetime({ indexed: true }),
    type: field.text(),
  },
});

/**
 * Incremental sync of Hacker News stories. HN item ids increase monotonically, so the highest
 * id seen (`state.since`) is the cursor: each run fetches the newest stories with a larger id.
 * No deletes (stories persist). The source is the real HN API by default (no key needed);
 * tests use a mock.
 */
export const hackerNewsSync = sync("hackernews-stories", {
  table: stories,
  mode: "incremental",
  schedule: "5m",
  async execute(state: HnState | undefined) {
    const { upserts, hasMore, nextState } = await getSource().fetchChanges(state);
    return {
      changes: upserts.map((s) => ({ type: "upsert" as const, key: s.id, values: s })),
      hasMore,
      nextState,
    };
  },
});

export const project = defineProject({ tables: [stories], syncs: [hackerNewsSync] });
