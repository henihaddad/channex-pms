-- Opportunities (spec 11 §11.8): what a person decided about one, and what the button wrote. The
-- opportunities themselves are found again in the calendar on every look and never stored.
CREATE TABLE "opportunity_decision" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"room_type_id" uuid,
	"kind" text NOT NULL,
	"key" text NOT NULL,
	"nights" date[] DEFAULT '{}'::date[] NOT NULL,
	"facts" jsonb NOT NULL,
	"amount_minor" bigint NOT NULL,
	"currency" text NOT NULL,
	"decision" text NOT NULL,
	"hidden_until" date,
	"operation_id" uuid,
	"decided_by" uuid,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	"undone_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "opportunity_decision" ADD CONSTRAINT "opportunity_decision_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opportunity_decision" ADD CONSTRAINT "opportunity_decision_property_id_property_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."property"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opportunity_decision" ADD CONSTRAINT "opportunity_decision_room_type_id_room_type_id_fk" FOREIGN KEY ("room_type_id") REFERENCES "public"."room_type"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opportunity_decision" ADD CONSTRAINT "opportunity_decision_operation_id_bulk_operation_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."bulk_operation"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "opportunity_decision_open_idx" ON "opportunity_decision" USING btree ("org_id","decided_at") WHERE "opportunity_decision"."undone_at" is null;--> statement-breakpoint
CREATE INDEX "opportunity_decision_property_idx" ON "opportunity_decision" USING btree ("property_id");--> statement-breakpoint
CREATE INDEX "opportunity_decision_room_type_idx" ON "opportunity_decision" USING btree ("room_type_id");--> statement-breakpoint
CREATE INDEX "opportunity_decision_operation_idx" ON "opportunity_decision" USING btree ("operation_id");
--> statement-breakpoint
ALTER TABLE "opportunity_decision" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "opportunity_decision" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "opportunity_decision" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "opportunity_decision" TO pms_app;
--> statement-breakpoint
ALTER TABLE "opportunity_decision" ADD CONSTRAINT opportunity_decision_shape CHECK (
  kind IN ('gap', 'late_stay', 'closed', 'soon', 'low_price', 'busy', 'weekend', 'extend', 'rules', 'channel_off', 'channel_missing', 'unpaid')
  AND decision IN ('done', 'hidden')
  AND (decision = 'hidden' OR hidden_until IS NULL)
  AND amount_minor >= 0
);
