CREATE TABLE "opportunity_action" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"key" text NOT NULL,
	"kind" text NOT NULL,
	"listing" text NOT NULL,
	"state" text NOT NULL,
	"until" date,
	"value_minor" bigint,
	"currency" text NOT NULL,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"frees" jsonb,
	"operation_id" uuid,
	"acted_by" uuid,
	"acted_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "opportunity_action" ADD CONSTRAINT "opportunity_action_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opportunity_action" ADD CONSTRAINT "opportunity_action_property_id_property_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."property"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "opportunity_action_key_idx" ON "opportunity_action" USING btree ("org_id","key","acted_at");--> statement-breakpoint
CREATE INDEX "opportunity_action_property_idx" ON "opportunity_action" USING btree ("property_id");--> statement-breakpoint
ALTER TABLE "opportunity_action" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "opportunity_action" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "opportunity_action" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "opportunity_action" TO pms_app;
--> statement-breakpoint
ALTER TABLE "opportunity_action" ADD CONSTRAINT opportunity_action_state CHECK (state IN ('applied', 'snoozed', 'dismissed'));
