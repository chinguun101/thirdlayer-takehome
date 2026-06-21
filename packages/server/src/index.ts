// @thirdlayer/server — platform: deploy, scheduler, sync worker, data API.
export { createApp } from "./api/app.js";
export { resolveTenant } from "./api/auth.js";
export { deployProject } from "./deploy/index.js";
export type { DeployResult, DeployedSync, DeployedTable } from "./deploy/index.js";
export { deployAndRun, runProjectSyncs, runSync, Scheduler } from "./engine/index.js";
export type { Lease, RunResult, SyncRunSummary } from "./engine/index.js";
export { migrate } from "./db/migrate.js";
export { closePool, getPool, withTenant, withTransaction } from "./db/index.js";
// Testing helper, also used by the example end-to-end tests.
export { ensureTestDatabaseReady } from "./db/testing.js";
