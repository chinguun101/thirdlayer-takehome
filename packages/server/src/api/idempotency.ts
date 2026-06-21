import type { PoolClient } from "../db/index.js";
import { ConflictError } from "./errors.js";

/**
 * End-to-end duplicate suppression for write endpoints (Rationale F2). With an `Idempotency-Key`,
 * the first request claims the key (UNIQUE row) and stores its response; a retry with the same
 * key replays the stored response instead of re-applying. Runs inside the request transaction,
 * so the claim, the work, and the response store commit atomically; a concurrent duplicate
 * blocks on the row lock and then replays.
 */
export async function withIdempotency<T>(
  tx: PoolClient,
  tenantId: string,
  key: string | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  if (!key) return fn();

  const claim = await tx.query(
    `INSERT INTO idempotency_keys (tenant_id, request_id) VALUES ($1, $2)
     ON CONFLICT DO NOTHING RETURNING request_id`,
    [tenantId, key],
  );

  if (claim.rowCount === 0) {
    const existing = await tx.query<{ response: unknown }>(
      `SELECT response FROM idempotency_keys WHERE tenant_id = $1 AND request_id = $2`,
      [tenantId, key],
    );
    const response = existing.rows[0]?.response;
    if (response === null || response === undefined) {
      throw new ConflictError("a request with this Idempotency-Key is already in progress");
    }
    return response as T;
  }

  const result = await fn();
  await tx.query(`UPDATE idempotency_keys SET response = $3::jsonb WHERE tenant_id = $1 AND request_id = $2`, [
    tenantId,
    key,
    JSON.stringify(result),
  ]);
  return result;
}
