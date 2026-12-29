CREATE TABLE "rate_change" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"rate_plan_id" uuid NOT NULL,
	"source" text NOT NULL,
	"changed_by" text,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"first_night" date NOT NULL,
	"last_night" date NOT NULL,
	"night_count" integer NOT NULL,
	"nights" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "rate_change" ADD CONSTRAINT "rate_change_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rate_change" ADD CONSTRAINT "rate_change_property_id_property_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."property"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rate_change" ADD CONSTRAINT "rate_change_rate_plan_id_rate_plan_id_fk" FOREIGN KEY ("rate_plan_id") REFERENCES "public"."rate_plan"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "rate_change_plan_idx" ON "rate_change" USING btree ("rate_plan_id","changed_at");--> statement-breakpoint
CREATE INDEX "rate_change_age_idx" ON "rate_change" USING btree ("changed_at");
--> statement-breakpoint
-- What every undo record of the last thirteen months took back, so that a calendar in use does not start without
-- a past: a record holds what each night said before, and what it became is what the next record found, or what the
-- night says now. A rule that was empty restricted nothing. Rates that follow another one had no record.
ALTER TABLE "bulk_operation" NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "rate_day" NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
WITH "nothing" AS (
  SELECT '{"minStay": 1, "maxStay": 0, "closedToArrival": false, "closedToDeparture": false, "stopSell": false}'::jsonb AS rules
), "told" AS (
  SELECT o.id, o.org_id, o.property_id, o.created_by, o.created_at,
    CASE WHEN o.input ->> 'kind' = 'cell_edit' THEN 'manual'
      WHEN o.input ->> 'kind' IN ('undo', 'rate_import', 'smart_pricing', 'smart_pricing_off') THEN o.input ->> 'kind'
      ELSE 'bulk' END AS source,
    (c ->> 'ratePlanId')::uuid AS plan, (c ->> 'date')::date AS night, v.key AS field,
    coalesce(nullif(v.value, 'null'), n.rules -> v.key, 'null') AS was
  FROM "nothing" n, "bulk_operation" o
    CROSS JOIN LATERAL jsonb_array_elements(CASE jsonb_typeof(o.inverse) WHEN 'array' THEN o.inverse ELSE '[]' END) c
    CROSS JOIN LATERAL jsonb_each(c -> 'values') v
  WHERE o.created_at > now() - interval '13 months'
    AND NOT (v.key IN ('minStayArrival', 'minStayThrough') AND v.value = 'null')
), "moved" AS (
  SELECT t.*, coalesce(
      lead(t.was) OVER (PARTITION BY t.plan, t.night, t.field ORDER BY t.created_at, t.id),
      nullif(d.values -> t.field, 'null'), n.rules -> t.field) AS became
  FROM "nothing" n, "told" t JOIN "rate_day" d ON d.rate_plan_id = t.plan AND d.date = t.night
), "nights" AS (
  SELECT id, org_id, property_id, plan, source, created_by, created_at, night,
    jsonb_object_agg(field, jsonb_build_array(was, became)) AS change
  FROM "moved" WHERE became IS NOT NULL AND was <> became GROUP BY 1, 2, 3, 4, 5, 6, 7, 8
)
INSERT INTO "rate_change" ("id", "org_id", "property_id", "rate_plan_id", "source", "changed_by", "changed_at",
  "first_night", "last_night", "night_count", "nights")
SELECT gen_random_uuid(), org_id, property_id, plan, source, created_by::text, created_at,
  min(night), max(night), count(*), jsonb_object_agg(night::text, change)
FROM "nights" GROUP BY id, org_id, property_id, plan, source, created_by, created_at;
--> statement-breakpoint
ALTER TABLE "rate_day" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "bulk_operation" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "rate_change" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "rate_change" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "rate_change" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "rate_change" TO pms_app;
