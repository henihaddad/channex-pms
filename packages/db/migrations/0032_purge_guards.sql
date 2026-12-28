-- A tenant that left must really be erased (spec 12 §12.3, spec 13 §13.4). Three triggers keep
-- history honest while a tenant is alive (booking revisions, invoiced folio lines, sent owner
-- statements) and also stopped the purge itself: no organization with one booking could be erased.
--
-- `purging(org)` is true only for the purge job: it runs outside every tenant (no app.org_id, so
-- never a request) and names the one organization it erases for that transaction.
CREATE OR REPLACE FUNCTION purging(p_org uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT app_org_id() IS NULL
    AND nullif(current_setting('app.purge_org', true), '')::uuid IS NOT DISTINCT FROM p_org
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION forbid_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF purging(OLD.org_id) THEN RETURN OLD; END IF;
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION folio_line_invoiced_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND purging(OLD.org_id) THEN RETURN OLD; END IF;
  IF OLD.invoice_id IS NOT NULL THEN RAISE EXCEPTION 'folio line is invoiced; issue a credit note instead'; END IF;
  RETURN COALESCE(NEW, OLD);
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION owner_statement_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st text;
BEGIN
  IF TG_OP = 'DELETE' AND purging(OLD.org_id) THEN RETURN OLD; END IF;
  SELECT state INTO st FROM owner_statement WHERE id = COALESCE(NEW.statement_id, OLD.statement_id);
  IF st IN ('sent', 'paid') THEN RAISE EXCEPTION 'statement is sent; lines are immutable (INV-13)'; END IF;
  RETURN COALESCE(NEW, OLD);
END $$;
