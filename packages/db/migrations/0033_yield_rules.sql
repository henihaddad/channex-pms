-- Smart pricing rules (spec 06 §6.5). `rate_day.rules` keeps the price under the rules and one
-- step per rule, so a run always starts from the night's own price and every price can say why.
-- No table is rewritten: the new columns are nullable and the new index covers no existing row.
CREATE TABLE "yield_rule" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"condition" jsonb NOT NULL,
	"action" jsonb NOT NULL,
	"property_ids" jsonb,
	"position" integer DEFAULT 0 NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "yield_settings" (
	"property_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"mode" text DEFAULT 'off' NOT NULL,
	"hold_hours" integer DEFAULT 48,
	"due_at" timestamp with time zone DEFAULT now(),
	"last_run_at" timestamp with time zone,
	"last_error" text,
	"summary" jsonb,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "rate_day" ADD COLUMN "rules" jsonb;--> statement-breakpoint
ALTER TABLE "rate_plan" ADD COLUMN "floor_minor" integer;--> statement-breakpoint
ALTER TABLE "rate_plan" ADD COLUMN "ceiling_minor" integer;--> statement-breakpoint
ALTER TABLE "yield_rule" ADD CONSTRAINT "yield_rule_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "yield_settings" ADD CONSTRAINT "yield_settings_property_id_property_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."property"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "yield_settings" ADD CONSTRAINT "yield_settings_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "yield_rule_org_idx" ON "yield_rule" USING btree ("org_id","position") WHERE "yield_rule"."archived_at" is null;--> statement-breakpoint
CREATE INDEX "yield_settings_run_idx" ON "yield_settings" USING btree ("last_run_at") WHERE "yield_settings"."mode" <> 'off';--> statement-breakpoint
CREATE INDEX "yield_settings_org_idx" ON "yield_settings" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "bulk_operation_rules_idx" ON "bulk_operation" USING btree ("org_id","created_at") WHERE "bulk_operation"."input"->>'kind' = 'yield_rule';--> statement-breakpoint
CREATE INDEX "rate_day_rules_idx" ON "rate_day" USING btree ("property_id","date") WHERE "rate_day"."rules" is not null;
--> statement-breakpoint
ALTER TABLE "yield_rule" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "yield_rule" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "yield_rule" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "yield_rule" TO pms_app;
--> statement-breakpoint
ALTER TABLE "yield_settings" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "yield_settings" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "yield_settings" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "yield_settings" TO pms_app;
--> statement-breakpoint
ALTER TABLE "yield_rule" ADD CONSTRAINT yield_rule_shape CHECK (
  condition->>'kind' IN ('dates', 'weekday', 'lead_time', 'occupancy', 'gap')
  AND jsonb_typeof(action->'adjustBps') = 'number'
  AND (action->>'adjustBps')::numeric BETWEEN -9000 AND 30000
  AND (property_ids IS NULL OR jsonb_typeof(property_ids) = 'array')
  AND length(btrim(name)) BETWEEN 1 AND 80
);
--> statement-breakpoint
ALTER TABLE "yield_settings" ADD CONSTRAINT yield_settings_mode CHECK (
  mode IN ('off', 'suggest', 'auto') AND (hold_hours IS NULL OR hold_hours >= 0)
);
--> statement-breakpoint
ALTER TABLE "rate_plan" ADD CONSTRAINT rate_plan_price_limits CHECK (
  (floor_minor IS NULL OR floor_minor >= 0)
  AND (ceiling_minor IS NULL OR ceiling_minor >= 0)
  AND (floor_minor IS NULL OR ceiling_minor IS NULL OR floor_minor <= ceiling_minor)
) NOT VALID;
--> statement-breakpoint
ALTER TABLE "rate_plan" VALIDATE CONSTRAINT rate_plan_price_limits;
--> statement-breakpoint
-- What is left of a night's rule basis after somebody else writes it: a price set by hand
-- becomes the night's own price, a minimum stay the rules set stays theirs, and the reverse.
CREATE FUNCTION rate_rules_after_edit(rules jsonb, edited jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN kept->'base' = '{}'::jsonb AND NOT coalesce((kept->>'pinned')::boolean, false) THEN NULL
    ELSE kept
  END
  FROM (
    SELECT CASE WHEN edited ? 'minStay' THEN r #- '{base,minStay}' ELSE r END AS kept
    FROM (
      SELECT CASE WHEN edited ?| array['rate', 'rates']
        THEN (rules #- '{base,rate}' #- '{base,rates}') - 'stopped'
        ELSE rules END AS r
    ) price
  ) stay
$$;
