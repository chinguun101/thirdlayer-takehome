import { z } from "zod";
import type { FieldSpec } from "./field.js";
import type { TableSchema } from "./table.js";

const isIsoDatetime = (s: string): boolean => !Number.isNaN(Date.parse(s));

function fieldToZod(spec: FieldSpec): z.ZodTypeAny {
  let base: z.ZodTypeAny;
  switch (spec.type) {
    case "text":
      base = z.string();
      break;
    case "number":
      base = z.number();
      break;
    case "boolean":
      base = z.boolean();
      break;
    case "datetime":
      base = z.string().refine(isIsoDatetime, "must be an ISO-8601 datetime string");
      break;
    case "select":
      base = hasOptions(spec) ? z.enum(spec.options as [string, ...string[]]) : z.string();
      break;
    case "multiSelect":
      base = z.array(hasOptions(spec) ? z.enum(spec.options as [string, ...string[]]) : z.string());
      break;
    case "json":
      base = z.unknown();
      break;
  }
  return spec.nullable ? base.nullable() : base;
}

function hasOptions(spec: FieldSpec): boolean {
  return Array.isArray(spec.options) && spec.options.length > 0;
}

/**
 * Compile a Zod validator for a declared schema (schema-on-write boundary, Spec §4.6).
 * Fields that are nullable or have a default are optional on input; undeclared keys are
 * stripped so a stored row matches the declared shape. Compile once per table and reuse.
 */
export function compileSchemaValidator(schema: TableSchema): z.ZodType<Record<string, unknown>> {
  const shape: Record<string, z.ZodTypeAny> = {};
  for (const [name, spec] of Object.entries(schema)) {
    const f = fieldToZod(spec);
    shape[name] = spec.nullable || spec.default !== undefined ? f.optional() : f;
  }
  return z.object(shape);
}

/**
 * Like {@link compileSchemaValidator} but every field is optional — for partial updates
 * (PATCH). Provided fields are validated; missing fields are left untouched; undeclared keys
 * are stripped.
 */
export function compilePartialValidator(schema: TableSchema): z.ZodType<Record<string, unknown>> {
  const shape: Record<string, z.ZodTypeAny> = {};
  for (const [name, spec] of Object.entries(schema)) {
    shape[name] = fieldToZod(spec).optional();
  }
  return z.object(shape);
}
