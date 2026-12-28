-- What `pms_app`, the role that every request takes on, may do, and what the role that connects has to
-- be able to do. The migrations give these rights once. A backup doesn't carry them, because it has to
-- fit a server on which the owner has another name, and a managed server has a will of its own, so
-- scripts/restore.sh and `db:migrate` give them again. Safe to run as often as one likes.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'pms_app') THEN
    CREATE ROLE pms_app NOLOGIN NOBYPASSRLS;
  END IF;
  -- on a managed Postgres the owner is no superuser and has to be a member to take the role on
  IF NOT pg_catalog.pg_has_role(current_user, 'pms_app', 'set') THEN
    EXECUTE format('GRANT pms_app TO %I WITH SET TRUE', current_user);
  END IF;
END $$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO pms_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO pms_app;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO pms_app;
--> statement-breakpoint
-- What later versions added: a backup may be older than that.
DO $$ DECLARE f regprocedure; BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_namespace WHERE nspname = 'reporting') THEN
    GRANT USAGE ON SCHEMA reporting TO pms_app;
    GRANT SELECT ON ALL TABLES IN SCHEMA reporting TO pms_app;
  END IF;
  -- the functions that look past the policies for one answer: for the app and nobody else
  FOR f IN
    SELECT p.oid::regprocedure FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.prosecdef AND p.prorettype <> 'trigger'::regtype
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO pms_app', f);
  END LOOP;
END $$;
--> statement-breakpoint
-- For a tenant's work the connection takes on `pms_app`, and the policies apply. As itself it signs people
-- in and looks for organizations with something to do. A superuser may look past every policy for that, and
-- so may the owner of a Neon or Supabase database. Where the owner is a role like any other (RDS, Cloud SQL)
-- FORCE would hold it to a tenant it does not have: nobody could sign up. The owner of a table can lift that.
DO $$ DECLARE t regclass; BEGIN
  IF NOT (SELECT rolsuper OR rolbypassrls FROM pg_catalog.pg_roles WHERE rolname = current_user) THEN
    FOR t IN
      SELECT c.oid::regclass FROM pg_catalog.pg_class c
        WHERE c.relnamespace = 'public'::regnamespace AND c.relforcerowsecurity
          AND pg_catalog.pg_get_userbyid(c.relowner) = current_user
    LOOP
      EXECUTE format('ALTER TABLE %s NO FORCE ROW LEVEL SECURITY', t);
    END LOOP;
  END IF;
END $$;
