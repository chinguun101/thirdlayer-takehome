-- 0002_app_role.sql — least-privilege, RLS-subject role for the externally-facing data API.
--
-- The platform connects as a privileged role used for migrations and the trusted control
-- plane (deploy, scheduler, sync apply). Superusers and table OWNERS bypass Row-Level
-- Security — even with FORCE — so to make RLS a genuine isolation backstop on the data API
-- (the surface that serves arbitrary developer requests), each data-API transaction runs
-- `SET LOCAL ROLE thirdlayer_app`. This role is non-superuser and non-BYPASSRLS, so the
-- policies from 0001 actually constrain it. The explicit tenant_id predicate in the repo
-- layer is still the primary guard; this makes the backstop real rather than decorative.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'thirdlayer_app') THEN
    CREATE ROLE thirdlayer_app NOLOGIN;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO thirdlayer_app;

-- Data plane: full row CRUD (row-filtered by RLS), read-only on table metadata it resolves.
GRANT SELECT, INSERT, UPDATE, DELETE ON rows TO thirdlayer_app;
GRANT SELECT ON table_definitions TO thirdlayer_app;
