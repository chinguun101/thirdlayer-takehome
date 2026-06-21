import { defineProject, field, sync, table } from "@thirdlayer/sdk";

// One project, TWO tables, TWO syncs — and both modes (replace + incremental).

const authors = table("authors", {
  primaryKey: "id",
  schema: { id: field.text(), name: field.text(), followers: field.number({ indexed: true }) },
});

const posts = table("posts", {
  primaryKey: "id",
  schema: {
    id: field.text(),
    title: field.text(),
    authorId: field.text(),
    published: field.boolean(),
  },
});

const AUTHORS = [
  { id: "a1", name: "Ada", followers: 1200 },
  { id: "a2", name: "Lin", followers: 340 },
];
const POSTS = [
  { id: "p1", title: "Hello world", authorId: "a1", published: true },
  { id: "p2", title: "Draft notes", authorId: "a2", published: false },
  { id: "p3", title: "Shipping it", authorId: "a1", published: true },
];

const authorsSync = sync("authors-sync", {
  table: authors,
  mode: "replace",
  schedule: "1h",
  async execute() {
    return { changes: AUTHORS.map((a) => ({ type: "upsert" as const, key: a.id, values: a })), hasMore: false };
  },
});

const postsSync = sync("posts-sync", {
  table: posts,
  mode: "incremental",
  schedule: "15m",
  async execute(state: { since?: number } | undefined) {
    const since = state?.since ?? 0;
    const slice = POSTS.slice(since);
    return {
      changes: slice.map((p) => ({ type: "upsert" as const, key: p.id, values: p })),
      hasMore: false,
      nextState: { since: POSTS.length },
    };
  },
});

export default defineProject({ tables: [authors, posts], syncs: [authorsSync, postsSync] });
