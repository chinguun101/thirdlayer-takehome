import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Project } from "@thirdlayer/sdk";

/** Fixed tenant used by the demo scripts when --tenant is omitted (valid UUID). */
export const DEMO_TENANT = "dec0ffee-0000-0000-0000-000000000001";

/** Dynamically load a project module and return its Project (default export or `project`). */
export async function loadProject(file: string): Promise<Project> {
  const mod = (await import(pathToFileURL(resolve(file)).href)) as {
    default?: Project;
    project?: Project;
  };
  const project = mod.default ?? mod.project;
  if (!project || !Array.isArray(project.tables) || !Array.isArray(project.syncs)) {
    throw new Error(
      `"${file}" must export a Project — \`export default defineProject(...)\` or \`export const project\`.`,
    );
  }
  return project;
}

export interface ParsedArgs {
  positionals: string[];
  flags: Record<string, string | boolean>;
}

/** Tiny arg parser: `--run` is boolean; other `--name value` flags take a value. */
export function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  const booleans = new Set(["run"]);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith("--")) {
      const name = a.slice(2);
      if (booleans.has(name)) flags[name] = true;
      else flags[name] = argv[++i] ?? "";
    } else {
      positionals.push(a);
    }
  }
  return { positionals, flags };
}
