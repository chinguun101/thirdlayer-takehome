import type { FieldType, SerializedSchema } from "@thirdlayer/sdk";

/** Field names are validated to this charset at declare/deploy time so they can be safely
 *  embedded in JSONB path expressions and index definitions (which can't be parameterized). */
export const SAFE_FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function assertSafeFieldName(name: string): void {
  if (!SAFE_FIELD_NAME.test(name)) {
    throw new Error(`Unsafe field name "${name}": must match ${SAFE_FIELD_NAME.source}`);
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function assertUuid(value: string): void {
  if (!UUID_RE.test(value)) throw new Error(`Expected a UUID, got "${value}"`);
}

/**
 * SQL expression that extracts a scalar field from the `data` jsonb, typed for comparison and
 * sorting. The same expression is used by both the deploy-time expression indexes and the
 * query compiler, so the planner can use the index. `name` must be validated first.
 */
export function scalarFieldExpr(type: FieldType, name: string): string {
  assertSafeFieldName(name);
  switch (type) {
    case "number":
      return `((data->>'${name}')::numeric)`;
    case "boolean":
      return `((data->>'${name}')::boolean)`;
    // datetime is compared/sorted as TEXT: ISO-8601 (UTC) sorts lexicographically =
    // chronologically, and a text expression is IMMUTABLE so it can back an index
    // (text→timestamptz is only STABLE and Postgres rejects it in index expressions).
    case "datetime":
    case "text":
    case "select":
      return `(data->>'${name}')`;
    case "multiSelect":
    case "json":
      throw new Error(`field "${name}" of type ${type} is not a scalar (no range/sort expression)`);
  }
}

/** Field types that get a B-tree expression index; others rely on the global GIN on `data`. */
export const SCALAR_TYPES = new Set<FieldType>(["text", "number", "boolean", "datetime", "select"]);

/** Fill declared defaults for fields missing from an (older) row — schema-on-read (Spec §5). */
export function fillReadDefaults(
  data: Record<string, unknown>,
  schema: SerializedSchema,
): Record<string, unknown> {
  let out = data;
  for (const [name, spec] of Object.entries(schema)) {
    if (spec.default !== undefined && !(name in out)) {
      if (out === data) out = { ...data };
      out[name] = spec.default;
    }
  }
  return out;
}
