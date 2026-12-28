CREATE TABLE "message_draft" (
	"thread_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"body_enc" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "message_draft_thread_id_user_id_pk" PRIMARY KEY("thread_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "booking" ADD COLUMN "agreed_checkin" text;--> statement-breakpoint
ALTER TABLE "booking" ADD COLUMN "agreed_checkout" text;--> statement-breakpoint
ALTER TABLE "maintenance_issue" ADD COLUMN "booking_id" uuid;--> statement-breakpoint
ALTER TABLE "maintenance_issue" ADD COLUMN "thread_id" uuid;--> statement-breakpoint
ALTER TABLE "maintenance_issue" ADD COLUMN "message_id" uuid;--> statement-breakpoint
ALTER TABLE "message" ADD COLUMN "scheduled_for" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "message" ADD COLUMN "hold_if_reply" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "message" ADD COLUMN "assist" jsonb;--> statement-breakpoint
ALTER TABLE "message" ADD COLUMN "original_enc" text;--> statement-breakpoint
ALTER TABLE "message_thread" ADD COLUMN "triage" jsonb;--> statement-breakpoint
ALTER TABLE "message_thread" ADD COLUMN "answer_needed" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "message_draft" ADD CONSTRAINT "message_draft_thread_id_message_thread_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."message_thread"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_draft" ADD CONSTRAINT "message_draft_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_draft" ADD CONSTRAINT "message_draft_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance_issue" ADD CONSTRAINT "maintenance_issue_booking_id_booking_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."booking"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "maintenance_issue_thread_idx" ON "maintenance_issue" USING btree ("thread_id");--> statement-breakpoint
CREATE INDEX "message_scheduled_idx" ON "message" USING btree ("scheduled_for") WHERE delivery_state = 'scheduled';--> statement-breakpoint
ALTER TABLE "message_draft" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "message_draft" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "message_draft" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "message_draft" TO pms_app;
--> statement-breakpoint
-- MSG-6 stays: a note has no direction, no delivery state and, now, no send time. Two states join
-- the guest messages: `scheduled` waits for its time, `held` was kept back because the guest wrote.
ALTER TABLE "message" DROP CONSTRAINT message_note_never_deliverable;
--> statement-breakpoint
ALTER TABLE "message" ADD CONSTRAINT message_note_never_deliverable CHECK (
  (kind = 'note' AND direction IS NULL AND delivery_state IS NULL AND provider_message_id IS NULL AND scheduled_for IS NULL)
  OR (kind = 'guest_message' AND direction IN ('inbound', 'outbound') AND delivery_state IN ('queued', 'sent', 'failed', 'received', 'scheduled', 'held')));
--> statement-breakpoint
ALTER TABLE "message" ADD CONSTRAINT message_scheduled_has_time CHECK (
  delivery_state NOT IN ('scheduled', 'held') OR (direction = 'outbound' AND scheduled_for IS NOT NULL));
--> statement-breakpoint
ALTER TABLE "booking" ADD CONSTRAINT booking_agreed_times CHECK (
  (agreed_checkin IS NULL OR agreed_checkin ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
  AND (agreed_checkout IS NULL OR agreed_checkout ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'));
