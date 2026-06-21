import type { FieldType, SerializedSchema } from "@thirdlayer/sdk";

export type ChangeKind = "add" | "remove" | "widen" | "options_add" | "nullable_loosen";

export interface SchemaChange {
  field: string;
  kind: ChangeKind;
  detail?: string;
}

export interface SchemaDiff {
  compatible: boolean;
  /** Semantic changes that warrant a version bump. */
  changes: SchemaChange[];
  errors: string[];
}

// Compatible widenings (old → new): read-safe, no rewrite (Spec §5).
const WIDEN: Partial<Record<FieldType, FieldType[]>> = {
  number: ["text"],
  datetime: ["text"],
  select: ["text"],
  boolean: ["text"],
};

/**
 * Diff a declared schema against the stored one and classify each change per the migration
 * policy (Spec §5): add / widen / loosen-nullability / add-enum-option are compatible
 * (metadata-only); narrowing or incompatible retypes, removing enum options, and tightening
 * nullability are rejected. Removing a field is a compatible soft-remove (kept in JSONB).
 */
export function diffSchema(oldSchema: SerializedSchema, newSchema: SerializedSchema): SchemaDiff {
  const changes: SchemaChange[] = [];
  const errors: string[] = [];

  for (const [name, nf] of Object.entries(newSchema)) {
    const of = oldSchema[name];
    if (!of) {
      changes.push({ field: name, kind: "add" });
      continue;
    }

    if (of.type !== nf.type) {
      if (WIDEN[of.type]?.includes(nf.type)) {
        changes.push({ field: name, kind: "widen", detail: `${of.type}→${nf.type}` });
      } else {
        errors.push(
          `field "${name}": incompatible type change ${of.type}→${nf.type} ` +
            "(narrowing/incompatible — supply an explicit transform)",
        );
      }
      continue;
    }

    if (of.type === "select" || of.type === "multiSelect") {
      const oldOpts = new Set(of.options ?? []);
      const newOpts = new Set(nf.options ?? []);
      const removed = [...oldOpts].filter((o) => !newOpts.has(o));
      const added = [...newOpts].filter((o) => !oldOpts.has(o));
      if (removed.length) {
        errors.push(
          `field "${name}": removing option(s) [${removed.join(", ")}] is unsafe (existing rows may use them)`,
        );
      } else if (added.length) {
        changes.push({ field: name, kind: "options_add", detail: added.join(",") });
      }
    }

    if (of.nullable && !nf.nullable) {
      errors.push(`field "${name}": making a nullable field required is unsafe (existing nulls)`);
    } else if (!of.nullable && nf.nullable) {
      changes.push({ field: name, kind: "nullable_loosen" });
    }
  }

  for (const name of Object.keys(oldSchema)) {
    if (!newSchema[name]) changes.push({ field: name, kind: "remove" });
  }

  return { compatible: errors.length === 0, changes, errors };
}
