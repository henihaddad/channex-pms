CREATE TABLE "channel_report" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"booking_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"waived_fees" boolean DEFAULT false NOT NULL,
	"state" text DEFAULT 'sending' NOT NULL,
	"error" text,
	"reported_by" text NOT NULL,
	"reported_at" timestamp with time zone DEFAULT now() NOT NULL,
	"settled_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "stay_state" ADD COLUMN "no_show_fee_minor" bigint;--> statement-breakpoint
ALTER TABLE "channel_report" ADD CONSTRAINT "channel_report_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_report" ADD CONSTRAINT "channel_report_booking_id_booking_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."booking"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "channel_report_booking_idx" ON "channel_report" USING btree ("booking_id");--> statement-breakpoint
CREATE INDEX "channel_report_org_idx" ON "channel_report" USING btree ("org_id");--> statement-breakpoint
CREATE UNIQUE INDEX "channel_report_once_idx" ON "channel_report" USING btree ("booking_id","kind") WHERE state <> 'refused';--> statement-breakpoint
ALTER TABLE "channel_report" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "channel_report" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "channel_report" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "channel_report" TO pms_app;
--> statement-breakpoint
ALTER TABLE "channel_report" ADD CONSTRAINT channel_report_kind CHECK (kind IN ('no_show', 'invalid_card', 'cancel_invalid_card'));
--> statement-breakpoint
ALTER TABLE "channel_report" ADD CONSTRAINT channel_report_state CHECK (state IN ('sending', 'accepted', 'refused'));
--> statement-breakpoint
ALTER TABLE "channel_report" ADD CONSTRAINT channel_report_settled CHECK ((state = 'sending') = (settled_at IS NULL));
--> statement-breakpoint
ALTER TABLE "stay_state" ADD CONSTRAINT stay_state_no_show_fee CHECK (no_show_fee_minor IS NULL OR no_show_fee_minor >= 0);
