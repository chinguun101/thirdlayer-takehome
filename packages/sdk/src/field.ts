/** The set of field types the platform understands (Spec §3.1). */
export type FieldType =
  | "text"
  | "number"
  | "boolean"
  | "datetime"
  | "select"
  | "multiSelect"
  | "json";

/**
 * The runtime descriptor a `field.*()` builder produces. `T` is a phantom type carrying
 * the TypeScript type this field maps to, used to infer a table's row type (`RowOf`).
 */
export interface FieldSpec<T = unknown> {
  readonly type: FieldType;
  readonly nullable: boolean;
  readonly indexed: boolean;
  /** Allowed values for `select` / `multiSelect`. */
  readonly options?: readonly string[];
  readonly default?: T;
  /** Phantom carrier of the resolved TS type; never present at runtime. */
  readonly _type?: T;
}

export interface FieldOpts<T> {
  /** Allow `null` (and treat the field as optional on write). */
  nullable?: boolean;
  /** Value filled in at read time for rows written before this field existed. */
  default?: T;
  /** Request a Postgres expression index for this field (Spec §6.4). */
  indexed?: boolean;
}

type Nullable<T, N> = N extends true ? T | null : T;

function makeSpec<T>(
  type: FieldType,
  opts?: FieldOpts<unknown>,
  options?: readonly string[],
): FieldSpec<T> {
  return {
    type,
    nullable: opts?.nullable ?? false,
    indexed: opts?.indexed ?? false,
    ...(options ? { options } : {}),
    ...(opts && "default" in opts ? { default: opts.default as T } : {}),
  };
}

function scalarField<Base>(type: FieldType) {
  return function build<N extends boolean = false>(
    opts?: FieldOpts<Base> & { nullable?: N },
  ): FieldSpec<Nullable<Base, N>> {
    return makeSpec<Nullable<Base, N>>(type, opts);
  };
}

export const text = scalarField<string>("text");
export const number = scalarField<number>("number");
export const boolean = scalarField<boolean>("boolean");
/** Stored as an ISO-8601 string. */
export const datetime = scalarField<string>("datetime");

/** An enum: `field.select(["open", "closed"])` infers the union `"open" | "closed"`. */
export function select<const O extends readonly [string, ...string[]], N extends boolean = false>(
  options: O,
  opts?: FieldOpts<O[number]> & { nullable?: N },
): FieldSpec<Nullable<O[number], N>> {
  return makeSpec<Nullable<O[number], N>>("select", opts, options);
}

/** A set of strings. With options, infers `Union[]`; without, `string[]`. */
export function multiSelect<const O extends readonly [string, ...string[]]>(
  options: O,
  opts?: FieldOpts<O[number][]>,
): FieldSpec<O[number][]>;
export function multiSelect(opts?: FieldOpts<string[]>): FieldSpec<string[]>;
export function multiSelect(arg1?: unknown, arg2?: unknown): FieldSpec<string[]> {
  if (Array.isArray(arg1)) {
    return makeSpec<string[]>("multiSelect", arg2 as FieldOpts<unknown>, arg1 as readonly string[]);
  }
  return makeSpec<string[]>("multiSelect", arg1 as FieldOpts<unknown> | undefined);
}

/** Arbitrary JSON. `field.json<MyShape>()` to type the payload. */
export function json<T = unknown>(opts?: FieldOpts<T>): FieldSpec<T> {
  return makeSpec<T>("json", opts);
}

/** The `field` namespace developers import: `field.text()`, `field.select([...])`, … */
export const field = { text, number, boolean, datetime, select, multiSelect, json };
