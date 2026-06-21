import { getPool, withTransaction } from "../db/index.js";

export interface Lease {
  /** Monotonic fencing token for this run (Spec §4.2, Rationale E1). */
  epoch: number;
  runId: number;
}

const LEASE_SECONDS = 60;

/**
 * Claim the single-run lease for a sync, atomically in Postgres (no external coordinator).
 * Succeeds only if no run is active or the previous lease has expired; bumps `lease_epoch`
 * (the fencing token) and opens a `sync_runs` row. Returns null if another run holds a live
 * lease — that is mutual exclusion: one active run per sync.
 */
export async function claimLease(syncId: string, workerId: string): Promise<Lease | null> {
  return withTransaction(async (tx) => {
    const claim = await tx.query<{ lease_epoch: string }>(
      `UPDATE sync_state
          SET status = 'running',
              lease_owner = $2,
              lease_epoch = lease_epoch + 1,
              lease_expires_at = now() + make_interval(secs => $3)
        WHERE sync_id = $1
          AND (status <> 'running' OR lease_expires_at < now())
      RETURNING lease_epoch`,
      [syncId, workerId, LEASE_SECONDS],
    );
    if (claim.rowCount === 0) return null;

    const epoch = Number(claim.rows[0]!.lease_epoch);
    const run = await tx.query<{ id: string }>(
      `INSERT INTO sync_runs (sync_id, run_epoch, status) VALUES ($1, $2, 'running') RETURNING id`,
      [syncId, epoch],
    );
    const runId = Number(run.rows[0]!.id);
    await tx.query(`UPDATE sync_state SET current_run_id = $2 WHERE sync_id = $1`, [syncId, runId]);
    return { epoch, runId };
  });
}

/** Extend our lease. Returns false if we no longer hold it (epoch advanced or owner changed). */
export async function heartbeat(syncId: string, epoch: number, workerId: string): Promise<boolean> {
  const res = await getPool().query(
    `UPDATE sync_state SET lease_expires_at = now() + make_interval(secs => $4)
      WHERE sync_id = $1 AND lease_epoch = $2 AND lease_owner = $3`,
    [syncId, epoch, workerId, LEASE_SECONDS],
  );
  return (res.rowCount ?? 0) > 0;
}
