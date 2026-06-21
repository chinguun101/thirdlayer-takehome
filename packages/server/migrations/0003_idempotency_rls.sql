-- 0003_idempotency_rls.sql — let the data-API role use idempotency keys, RLS-isolated.

GRANT SELECT, INSERT, UPDATE ON idempotency_keys TO thirdlayer_app;

ALTER TABLE idempotency_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE idempotency_keys FORCE ROW LEVEL SECURITY;

CREATE POLICY idempotency_keys_tenant_isolation ON idempotency_keys
  USING      (tenant_id = current_setting('app.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);
