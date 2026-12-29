-- Opportunities (spec 11 §11.8): what a person decided about one, and what the press wrote on the
-- calendar or to a guest. The opportunities themselves are found again on every look, never stored.
CREATE TABLE "opportunity_decision" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"press_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"room_type_id" uuid,
	"booking_id" uuid,
	"kind" text NOT NULL,
	"key" text NOT NULL,
	"nights" date[] DEFAULT '{}'::date[] NOT NULL,
	"decision" text NOT NULL,
	"hidden_until" date,
	"operation_id" uuid,
	"message_id" uuid,
	"decided_by" uuid,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "opportunity_decision_kind" CHECK (kind in ('gap', 'late_stay', 'closed', 'extend', 'channel_missing') and decision in ('done', 'hidden')),
	CONSTRAINT "opportunity_decision_shape" CHECK ((decision = 'hidden' or hidden_until is null) and (kind = 'extend') = (booking_id is not null) and (kind = 'extend' and decision = 'done') = (message_id is not null))
);
--> statement-breakpoint
ALTER TABLE "opportunity_decision" ADD CONSTRAINT "opportunity_decision_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opportunity_decision" ADD CONSTRAINT "opportunity_decision_property_id_property_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."property"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opportunity_decision" ADD CONSTRAINT "opportunity_decision_room_type_id_room_type_id_fk" FOREIGN KEY ("room_type_id") REFERENCES "public"."room_type"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opportunity_decision" ADD CONSTRAINT "opportunity_decision_booking_id_booking_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."booking"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opportunity_decision" ADD CONSTRAINT "opportunity_decision_operation_id_bulk_operation_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."bulk_operation"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opportunity_decision" ADD CONSTRAINT "opportunity_decision_message_id_message_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."message"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "opportunity_decision_org_idx" ON "opportunity_decision" USING btree ("org_id","decided_at");--> statement-breakpoint
CREATE INDEX "opportunity_decision_press_idx" ON "opportunity_decision" USING btree ("press_id");--> statement-breakpoint
CREATE INDEX "opportunity_decision_property_idx" ON "opportunity_decision" USING btree ("property_id");--> statement-breakpoint
CREATE INDEX "opportunity_decision_room_type_idx" ON "opportunity_decision" USING btree ("room_type_id");--> statement-breakpoint
CREATE INDEX "opportunity_decision_booking_idx" ON "opportunity_decision" USING btree ("booking_id") WHERE booking_id is not null;--> statement-breakpoint
CREATE INDEX "opportunity_decision_operation_idx" ON "opportunity_decision" USING btree ("operation_id") WHERE operation_id is not null;--> statement-breakpoint
CREATE INDEX "opportunity_decision_message_idx" ON "opportunity_decision" USING btree ("message_id") WHERE message_id is not null;--> statement-breakpoint
ALTER TABLE "opportunity_decision" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "opportunity_decision" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "opportunity_decision" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "opportunity_decision" TO pms_app;
