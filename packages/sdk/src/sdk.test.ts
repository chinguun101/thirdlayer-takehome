import { beforeEach, describe, expect, expectTypeOf, it } from "vitest";
import { field } from "./field.js";
import { type RowOf, table } from "./table.js";
import { sync } from "./sync.js";
import { parseSchedule } from "./schedule.js";
import { compileSchemaValidator } from "./validate.js";
import { defineProject, serializeSchema } from "./project.js";
import { resetRegistry } from "./registry.js";

const issuesSchema = {
  id: field.text(),
  title: field.text(),
  state: field.select(["open", "in_progress", "closed"]),
  assignee: field.text({ nullable: true }),
  comments: field.number({ indexed: true }),
  labels: field.multiSelect(),
  createdAt: field.datetime({ indexed: true }),
  isUrgent: field.boolean(),
};

beforeEach(() => {
  resetRegistry();
});

describe("field", () => {
  it("builds specs with defaults and options", () => {
    expect(field.text()).toMatchObject({ type: "text", nullable: false, indexed: false });
    expect(field.text({ nullable: true })).toMatchObject({ type: "text", nullable: true });
    expect(field.number({ indexed: true })).toMatchObject({ type: "number", indexed: true });
    expect(field.select(["a", "b"])).toMatchObject({ type: "select", options: ["a", "b"] });
    expect(field.multiSelect()).toMatchObject({ type: "multiSelect" });
  });

  it("infers row value types from the schema", () => {
    type Row = RowOf<typeof issuesSchema>;
    expectTypeOf<Row["id"]>().toEqualTypeOf<string>();
    expectTypeOf<Row["state"]>().toEqualTypeOf<"open" | "in_progress" | "closed">();
    expectTypeOf<Row["assignee"]>().toEqualTypeOf<string | null>();
    expectTypeOf<Row["comments"]>().toEqualTypeOf<number>();
    expectTypeOf<Row["labels"]>().toEqualTypeOf<string[]>();
    expectTypeOf<Row["isUrgent"]>().toEqualTypeOf<boolean>();
  });
});

describe("table", () => {
  it("returns a typed handle", () => {
    const issues = table("issues", { primaryKey: "id", schema: issuesSchema });
    expect(issues.name).toBe("issues");
    expect(issues.primaryKey).toBe("id");
  });

  it("rejects a primaryKey that is not in the schema", () => {
    expect(() =>
      // @ts-expect-error -- "nope" is not a key of the schema
      table("bad", { primaryKey: "nope", schema: issuesSchema }),
    ).toThrow(/primaryKey "nope"/);
  });
});

describe("sync", () => {
  it("defaults schedule to manual and type-checks execute values", () => {
    const issues = table("issues", { primaryKey: "id", schema: issuesSchema });
    const s = sync("issues-sync", {
      table: issues,
      mode: "replace",
      async execute() {
        return {
          changes: [
            {
              type: "upsert",
              key: "ISSUE-1",
              values: {
                id: "ISSUE-1",
                title: "x",
                state: "open",
                assignee: null,
                comments: 0,
                labels: [],
                createdAt: "2026-01-01T00:00:00Z",
                isUrgent: false,
              },
            },
          ],
          hasMore: false,
        };
      },
    });
    expect(s).toMatchObject({ name: "issues-sync", tableName: "issues", schedule: "manual" });
  });

  it("rejects an invalid schedule at declare time", () => {
    const issues = table("issues", { primaryKey: "id", schema: issuesSchema });
    expect(() =>
      sync("bad", { table: issues, mode: "replace", schedule: "0 * * * *", execute: async () => ({ changes: [], hasMore: false }) }),
    ).toThrow(/Invalid schedule/);
  });
});

describe("parseSchedule", () => {
  it("parses manual and intervals, rejects junk", () => {
    expect(parseSchedule("manual")).toEqual({ raw: "manual", kind: "manual" });
    expect(parseSchedule("15m")).toEqual({ raw: "15m", kind: "interval", intervalMs: 900_000 });
    expect(parseSchedule("2h")).toEqual({ raw: "2h", kind: "interval", intervalMs: 7_200_000 });
    expect(() => parseSchedule("nonsense")).toThrow();
    expect(() => parseSchedule("0m")).toThrow();
  });
});

describe("serializeSchema + defineProject", () => {
  it("serializes to the metadata shape", () => {
    const s = serializeSchema(issuesSchema);
    expect(s.state).toEqual({ type: "select", nullable: false, indexed: false, options: ["open", "in_progress", "closed"] });
    expect(s.comments).toEqual({ type: "number", nullable: false, indexed: true });
  });

  it("collects declared tables/syncs and validates references", () => {
    const issues = table("issues", { primaryKey: "id", schema: issuesSchema });
    sync("issues-sync", { table: issues, mode: "replace", execute: async () => ({ changes: [], hasMore: false }) });
    const project = defineProject();
    expect(project.tables.map((t) => t.name)).toEqual(["issues"]);
    expect(project.syncs.map((s) => s.name)).toEqual(["issues-sync"]);
  });
});

describe("compileSchemaValidator", () => {
  const validator = compileSchemaValidator(issuesSchema);
  const valid = {
    id: "ISSUE-1",
    title: "Fix bug",
    state: "open",
    comments: 3,
    labels: ["bug", "urgent"],
    createdAt: "2026-01-01T00:00:00Z",
    isUrgent: true,
  };

  it("accepts a valid row and strips undeclared keys", () => {
    const parsed = validator.parse({ ...valid, extraneous: "dropme" });
    expect(parsed).not.toHaveProperty("extraneous");
    expect(parsed.state).toBe("open");
  });

  it("rejects an out-of-range select value and wrong types", () => {
    expect(() => validator.parse({ ...valid, state: "frozen" })).toThrow();
    expect(() => validator.parse({ ...valid, comments: "lots" })).toThrow();
    expect(() => validator.parse({ ...valid, createdAt: "not-a-date" })).toThrow();
  });

  it("treats nullable/defaulted fields as optional", () => {
    expect(() => validator.parse(valid)).not.toThrow(); // assignee omitted is fine (nullable)
  });
});
