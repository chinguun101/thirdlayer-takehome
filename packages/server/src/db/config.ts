import process from "node:process";

let envLoaded = false;

/**
 * Best-effort load of the repo-root `.env` (real environment variables always win).
 * Uses Node's built-in loader (Node >= 20.12) so we take on no `dotenv` dependency.
 */
export function loadEnv(): void {
  if (envLoaded) return;
  envLoaded = true;
  try {
    process.loadEnvFile();
  } catch {
    // No .env present — rely on the ambient environment / defaults.
  }
}

const DEFAULT_DATABASE_URL = "postgres://thirdlayer:thirdlayer@localhost:5432/thirdlayer";

/** The Postgres connection string. Falls back to the docker-compose dev database. */
export function databaseUrl(): string {
  loadEnv();
  return process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL;
}
