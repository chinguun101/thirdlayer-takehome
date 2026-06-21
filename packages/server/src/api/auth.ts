import process from "node:process";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function bearer(header: string | undefined): string | undefined {
  if (!header) return undefined;
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  return m ? m[1] : undefined;
}

let cachedMap: Record<string, string> | null = null;
function apiKeyMap(): Record<string, string> {
  if (cachedMap) return cachedMap;
  try {
    cachedMap = process.env.TL_API_KEYS ? (JSON.parse(process.env.TL_API_KEYS) as Record<string, string>) : {};
  } catch {
    cachedMap = {};
  }
  return cachedMap;
}

/**
 * Resolve an API key to a tenant id. Simplified for the take-home: a `TL_API_KEYS` env
 * (JSON `{ key: tenantUuid }`) is consulted first; otherwise a key that is itself a UUID is
 * treated as the tenant id (dev convenience). A real deployment would hash keys in a table.
 */
export function resolveTenant(authHeader?: string, apiKeyHeader?: string): string | null {
  const token = bearer(authHeader) ?? apiKeyHeader;
  if (!token) return null;
  const mapped = apiKeyMap()[token];
  if (mapped) return mapped;
  if (UUID_RE.test(token)) return token;
  return null;
}
