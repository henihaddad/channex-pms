-- PERF-1: the tenant rule asks which organization this is once per query, not once per row, and as
-- a value Postgres does not look up while it plans. It used to look it up, found an organization it
-- had not counted yet, expected one row of it everywhere and read a new customer's twenty thousand
-- reservations again for each of their guests. What the rule lets through stays the same.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT polname, polrelid::regclass AS tab, split_part(trim(BOTH '()' FROM pg_get_expr(polqual, polrelid)), ' ', 1) AS col
    FROM pg_policy
    WHERE pg_get_expr(polqual, polrelid) ~ '^\((org_id|id) = app_org_id\(\)\)$'
      AND pg_get_expr(polwithcheck, polrelid) = pg_get_expr(polqual, polrelid)
  LOOP
    EXECUTE format(
      'ALTER POLICY %I ON %s USING (%I = (SELECT app_org_id())) WITH CHECK (%I = (SELECT app_org_id()))',
      r.polname, r.tab, r.col, r.col
    );
  END LOOP;
END $$;--> statement-breakpoint
-- the lines of an invoice, for the list of invoices of a month
CREATE INDEX "folio_line_invoice_idx" ON "folio_line" USING btree ("invoice_id") WHERE invoice_id is not null;
