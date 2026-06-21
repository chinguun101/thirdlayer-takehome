import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { field, resetRegistry, sync, table } from "@thirdlayer/sdk";
import { closePool, getPool } from "../db/index.js";
import { ensureTestDatabaseReady, freshTenant } from "../db/testing.js";
import { deployProject } from "../deploy/index.js";
import { claimLease } from "./lease.js";

async function deployOneSync(tenant: string): Promise<string> {
  const issues = table("issues", { primaryKey: "id", schema: { id: field.text() } });
  const s = sync("s", {
    table: issues,
    mode: "replace",
    execute: async () => ({ changes: [], hasMore: false }),
  });
  const res = await deployProject(tenant, { tables: [issues], syncs: [s] });
  return res.syncs[0]!.id;
}

describe("lease + fencing", () => {
  beforeAll(async () => {
    await ensureTestDatabaseReady();
  });
  afterAll(async () => {
    await closePool();
  });
  beforeEach(() => {
    resetRegistry();
  });

  it("grants one live lease at a time (mutual exclusion)", async () => {
    const syncId = await deployOneSync(freshTenant());
    const l1 = await claimLease(syncId, "w1");
    expect(l1).not.toBeNull();
    const l2 = await claimLease(syncId, "w2");
    expect(l2).toBeNull();
  });

  it("fences stale writes: only the current epoch advances the cursor", async () => {
    const syncId = await deployOneSync(freshTenant());
    const l1 = (await claimLease(syncId, "w1"))!;

    const current = await getPool().query(
      `UPDATE sync_state SET cursor = '{"p":1}'::jsonb WHERE sync_id = $1 AND lease_epoch = $2`,
      [syncId, l1.epoch],
    );
    expect(current.rowCount).toBe(1);

    const stale = await getPool().query(
      `UPDATE sync_state SET cursor = '{"p":2}'::jsonb WHERE sync_id = $1 AND lease_epoch = $2`,
      [syncId, l1.epoch - 1],
    );
    expect(stale.rowCount).toBe(0);
  });

  it("a new owner takes over an expired lease and supersedes the old epoch", async () => {
    const syncId = await deployOneSync(freshTenant());
    const l1 = (await claimLease(syncId, "w1"))!;

    await getPool().query(
      `UPDATE sync_state SET lease_expires_at = now() - interval '1 second' WHERE sync_id = $1`,
      [syncId],
    );
    const l2 = (await claimLease(syncId, "w2"))!;
    expect(l2.epoch).toBe(l1.epoch + 1);

    const old = await getPool().query(
      `UPDATE sync_state SET cursor = '{}'::jsonb WHERE sync_id = $1 AND lease_epoch = $2`,
      [syncId, l1.epoch],
    );
    expect(old.rowCount).toBe(0);
    const fresh = await getPool().query(
      `UPDATE sync_state SET cursor = '{}'::jsonb WHERE sync_id = $1 AND lease_epoch = $2`,
      [syncId, l2.epoch],
    );
    expect(fresh.rowCount).toBe(1);
  });
});
