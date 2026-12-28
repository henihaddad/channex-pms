CREATE TABLE "price_suggestion" (
	"rate_plan_id" uuid NOT NULL,
	"date" date NOT NULL,
	"org_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"price_minor" integer NOT NULL,
	"current_minor" integer,
	"min_stay" integer,
	"min_stay_before" integer,
	"rail" text,
	"steps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"settings_version" integer DEFAULT 1 NOT NULL,
	"baseline_minor" integer,
	"applied" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"dismissed_minor" integer,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "price_suggestion_rate_plan_id_date_pk" PRIMARY KEY("rate_plan_id","date")
);
--> statement-breakpoint
CREATE TABLE "smart_pricing" (
	"rate_plan_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"mode" text DEFAULT 'off' NOT NULL,
	"strategy" text DEFAULT 'balanced' NOT NULL,
	"base_minor" integer,
	"min_minor" integer,
	"max_minor" integer,
	"max_step_bps" integer,
	"hold_hours" integer,
	"factors" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"window_days" integer DEFAULT 365 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"enabled_at" timestamp with time zone,
	"last_run_at" timestamp with time zone,
	"last_error" text,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "season" ADD COLUMN "uplift_bps" integer;--> statement-breakpoint
ALTER TABLE "price_suggestion" ADD CONSTRAINT "price_suggestion_rate_plan_id_rate_plan_id_fk" FOREIGN KEY ("rate_plan_id") REFERENCES "public"."rate_plan"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_suggestion" ADD CONSTRAINT "price_suggestion_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_suggestion" ADD CONSTRAINT "price_suggestion_property_id_property_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."property"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "smart_pricing" ADD CONSTRAINT "smart_pricing_rate_plan_id_rate_plan_id_fk" FOREIGN KEY ("rate_plan_id") REFERENCES "public"."rate_plan"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "smart_pricing" ADD CONSTRAINT "smart_pricing_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "smart_pricing" ADD CONSTRAINT "smart_pricing_property_id_property_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."property"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "price_suggestion_property_idx" ON "price_suggestion" USING btree ("property_id","date");--> statement-breakpoint
CREATE INDEX "price_suggestion_open_idx" ON "price_suggestion" USING btree ("org_id","date") WHERE state = 'open';--> statement-breakpoint
CREATE INDEX "smart_pricing_property_idx" ON "smart_pricing" USING btree ("property_id");--> statement-breakpoint
ALTER TABLE "smart_pricing" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "smart_pricing" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "smart_pricing" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
ALTER TABLE "price_suggestion" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "price_suggestion" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "price_suggestion" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "smart_pricing", "price_suggestion" TO pms_app;
--> statement-breakpoint
ALTER TABLE "smart_pricing" ADD CONSTRAINT smart_pricing_mode CHECK (
  mode IN ('off', 'suggest', 'autopilot') AND strategy IN ('fill', 'balanced', 'earn')
);
--> statement-breakpoint
ALTER TABLE "smart_pricing" ADD CONSTRAINT smart_pricing_limits CHECK (
  (base_minor IS NULL OR base_minor > 0)
  AND (min_minor IS NULL OR min_minor > 0)
  AND (max_minor IS NULL OR max_minor > 0)
  AND (min_minor IS NULL OR max_minor IS NULL OR min_minor <= max_minor)
  AND (max_step_bps IS NULL OR max_step_bps > 0)
  AND (hold_hours IS NULL OR hold_hours >= 0)
  AND (mode <> 'autopilot' OR min_minor IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "price_suggestion" ADD CONSTRAINT price_suggestion_values CHECK (
  state IN ('open', 'applied', 'steady', 'hand', 'dismissed')
  AND price_minor > 0
  AND jsonb_typeof(steps) = 'array'
  AND jsonb_typeof(applied) = 'array'
);
--> statement-breakpoint
ALTER TABLE "season" ADD CONSTRAINT season_uplift CHECK (uplift_bps IS NULL OR uplift_bps BETWEEN -9000 AND 50000);
