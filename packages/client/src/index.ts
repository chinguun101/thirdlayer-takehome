// @thirdlayer/client — typed client over the data REST API (Spec §6.5).
import { randomUUID } from "node:crypto";

export type FilterNode =
  | { and: FilterNode[] }
  | { or: FilterNode[] }
  | ({ property: string } & Record<string, unknown>);

export interface SortSpec {
  property: string;
  direction: "ascending" | "descending";
}

export interface QueryParams {
  table: string;
  filter?: FilterNode;
  sorts?: SortSpec[];
  page_size?: number;
  start_cursor?: string;
}

export interface QueryResult<T> {
  results: T[];
  has_more: boolean;
  next_cursor: string | null;
}

export interface ClientOptions {
  apiKey: string;
  baseUrl?: string;
  /** Injectable for tests; defaults to the global fetch. */
  fetch?: typeof globalThis.fetch;
  /** Retries on network error / 5xx (with the idempotency key reused). Default 2. */
  maxRetries?: number;
}

export class TLClientError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: unknown,
  ) {
    super(message);
    this.name = "TLClientError";
  }
}

const DEFAULT_BASE_URL = "http://localhost:8787";

const enc = encodeURIComponent;
const delay = (attempt: number) => new Promise((r) => setTimeout(r, 50 * 2 ** attempt));

interface RequestOptions {
  body?: unknown;
  idempotencyKey?: string;
}

export class Client {
  readonly #apiKey: string;
  readonly #baseUrl: string;
  readonly #fetch: typeof globalThis.fetch;
  readonly #maxRetries: number;

  constructor(opts: ClientOptions) {
    this.#apiKey = opts.apiKey;
    this.#baseUrl = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.#fetch = opts.fetch ?? globalThis.fetch;
    this.#maxRetries = opts.maxRetries ?? 2;
  }

  query<T = Record<string, unknown>>(params: QueryParams): Promise<QueryResult<T>> {
    const { table, ...body } = params;
    return this.#request("POST", `/v1/tables/${enc(table)}/query`, { body });
  }

  getRow<T = Record<string, unknown>>(p: { table: string; key: string }): Promise<T> {
    return this.#request("GET", `/v1/tables/${enc(p.table)}/rows/${enc(p.key)}`);
  }

  /** Create (upsert) a row. An idempotency key is generated if not supplied, so the built-in
   *  retry never double-writes. */
  createRow<T = Record<string, unknown>>(p: {
    table: string;
    values: Record<string, unknown>;
    idempotencyKey?: string;
  }): Promise<T> {
    return this.#request("POST", `/v1/tables/${enc(p.table)}/rows`, {
      body: { values: p.values },
      idempotencyKey: p.idempotencyKey ?? randomUUID(),
    });
  }

  updateRow<T = Record<string, unknown>>(p: {
    table: string;
    key: string;
    values: Record<string, unknown>;
  }): Promise<T> {
    return this.#request("PATCH", `/v1/tables/${enc(p.table)}/rows/${enc(p.key)}`, {
      body: { values: p.values },
    });
  }

  deleteRow(p: { table: string; key: string }): Promise<{ deleted: boolean }> {
    return this.#request("DELETE", `/v1/tables/${enc(p.table)}/rows/${enc(p.key)}`);
  }

  async #request<T>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
    const headers: Record<string, string> = { authorization: `Bearer ${this.#apiKey}` };
    if (opts.body !== undefined) headers["content-type"] = "application/json";
    if (opts.idempotencyKey) headers["idempotency-key"] = opts.idempotencyKey;
    const url = this.#baseUrl + path;
    const init: RequestInit = {
      method,
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    };

    let lastError: unknown;
    for (let attempt = 0; attempt <= this.#maxRetries; attempt++) {
      let res: Response;
      try {
        res = await this.#fetch(url, init);
      } catch (err) {
        lastError = err; // network error
        if (attempt < this.#maxRetries) {
          await delay(attempt);
          continue;
        }
        throw err;
      }
      if (res.status >= 500 && attempt < this.#maxRetries) {
        await res.text().catch(() => undefined);
        await delay(attempt);
        continue;
      }
      if (!res.ok) throw await toError(res);
      return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
    }
    throw lastError ?? new Error("request failed");
  }
}

async function toError(res: Response): Promise<TLClientError> {
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    body = await res.text().catch(() => undefined);
  }
  const message =
    body && typeof body === "object" && "error" in body
      ? String((body as { error: unknown }).error)
      : `HTTP ${res.status}`;
  return new TLClientError(message, res.status, body);
}
