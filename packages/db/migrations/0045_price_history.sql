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
ALTER TABLE "rate_change" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "rate_change" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "rate_change" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "rate_change" TO pms_app;
