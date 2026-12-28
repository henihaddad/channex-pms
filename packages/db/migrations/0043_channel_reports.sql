-- spec 05 BK-13: what the channel that sold a booking is told about it (a guest who never came, a
-- card that does not work), kept until the channel has answered.
CREATE TABLE "channel_report" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"booking_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"waived_fees" boolean,
	"state" text DEFAULT 'waiting' NOT NULL,
	"answer" text,
	"unsure" boolean DEFAULT false NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"asked_by" text,
	"asked_at" timestamp with time zone NOT NULL,
	"try_at" timestamp with time zone,
	"told_at" timestamp with time zone,
	"other_card_by" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "payment_instrument" ADD COLUMN "given_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "channel_report" ADD CONSTRAINT "channel_report_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_report" ADD CONSTRAINT "channel_report_booking_id_booking_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."booking"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "channel_report_booking_idx" ON "channel_report" USING btree ("booking_id","asked_at");--> statement-breakpoint
CREATE UNIQUE INDEX "channel_report_waiting_idx" ON "channel_report" USING btree ("booking_id","kind") WHERE state = 'waiting';--> statement-breakpoint
CREATE INDEX "channel_report_due_idx" ON "channel_report" USING btree ("try_at") WHERE state = 'waiting';--> statement-breakpoint
CREATE INDEX "channel_report_org_idx" ON "channel_report" USING btree ("org_id","asked_at");--> statement-breakpoint
CREATE INDEX "stay_state_no_show_idx" ON "stay_state" USING btree ("org_id","no_show_at") WHERE state = 'no_show';
--> statement-breakpoint
ALTER TABLE "channel_report" ADD CONSTRAINT channel_report_shape CHECK (
  kind IN ('no_show', 'invalid_card', 'cancel_invalid_card')
  AND state IN ('waiting', 'told', 'refused', 'late', 'dropped')
  AND (kind = 'no_show') = (waived_fees IS NOT NULL)
  AND (state = 'waiting') = (try_at IS NOT NULL)
  AND (state <> 'told' OR told_at IS NOT NULL)
  AND (state <> 'refused' OR answer IS NOT NULL)
  AND (other_card_by IS NULL OR kind = 'invalid_card')
);
--> statement-breakpoint
ALTER TABLE "channel_report" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "channel_report" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "channel_report" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "channel_report" TO pms_app;
