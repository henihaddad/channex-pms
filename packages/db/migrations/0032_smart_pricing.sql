CREATE TABLE "smart_price_night" (
	"rate_plan_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"date" date NOT NULL,
	"price_minor" bigint NOT NULL,
	"min_stay" integer,
	"usual_min_stay" integer,
	"factors" jsonb NOT NULL,
	"settings_version" integer NOT NULL,
	"applied_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "smart_price_night_rate_plan_id_date_pk" PRIMARY KEY("rate_plan_id","date")
);
--> statement-breakpoint
CREATE TABLE "smart_pricing" (
	"rate_plan_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"started_at" timestamp with time zone,
	"last_run_at" timestamp with time zone,
	"last_run" jsonb,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "smart_price_night" ADD CONSTRAINT "smart_price_night_rate_plan_id_rate_plan_id_fk" FOREIGN KEY ("rate_plan_id") REFERENCES "public"."rate_plan"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "smart_price_night" ADD CONSTRAINT "smart_price_night_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "smart_price_night" ADD CONSTRAINT "smart_price_night_property_id_property_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."property"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "smart_pricing" ADD CONSTRAINT "smart_pricing_rate_plan_id_rate_plan_id_fk" FOREIGN KEY ("rate_plan_id") REFERENCES "public"."rate_plan"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "smart_pricing" ADD CONSTRAINT "smart_pricing_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "smart_pricing" ADD CONSTRAINT "smart_pricing_property_id_property_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."property"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "smart_price_night_property_idx" ON "smart_price_night" USING btree ("property_id","date");--> statement-breakpoint
CREATE INDEX "smart_pricing_property_idx" ON "smart_pricing" USING btree ("property_id");--> statement-breakpoint
ALTER TABLE "smart_pricing" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "smart_pricing" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "smart_pricing" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "smart_pricing" TO pms_app;
--> statement-breakpoint
ALTER TABLE "smart_price_night" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "smart_price_night" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "smart_price_night" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "smart_price_night" TO pms_app;
--> statement-breakpoint
ALTER TABLE "smart_pricing" ADD CONSTRAINT smart_pricing_settings CHECK (jsonb_typeof(settings) = 'object');
--> statement-breakpoint
ALTER TABLE "smart_price_night" ADD CONSTRAINT smart_price_night_values CHECK (
  price_minor > 0 AND (min_stay IS NULL OR min_stay > 0) AND (usual_min_stay IS NULL OR usual_min_stay > 0)
);
