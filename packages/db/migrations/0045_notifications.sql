CREATE TABLE "notification" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"subject_id" text NOT NULL,
	"property_id" uuid,
	"facts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"urgent" boolean DEFAULT false NOT NULL,
	"dedupe_key" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"push_at" timestamp with time zone,
	"pushed_at" timestamp with time zone,
	"mail_at" timestamp with time zone,
	"mailed_at" timestamp with time zone,
	"tries" integer DEFAULT 0 NOT NULL,
	"shown_at" timestamp with time zone,
	"seen_at" timestamp with time zone,
	"read_at" timestamp with time zone,
	"settled_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "notification_settings" (
	"org_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"active_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_settings_org_id_user_id_pk" PRIMARY KEY("org_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "notification_watch" (
	"org_id" uuid PRIMARY KEY NOT NULL,
	"seen_to" timestamp with time zone NOT NULL,
	"recent" jsonb DEFAULT '[]'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "push_device" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"endpoint_hash" text NOT NULL,
	"subscription_enc" text NOT NULL,
	"name" text NOT NULL,
	"failures" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	CONSTRAINT "push_device_endpoint_hash_unique" UNIQUE("endpoint_hash")
);
--> statement-breakpoint
CREATE TABLE "push_key" (
	"id" text PRIMARY KEY DEFAULT 'vapid' NOT NULL,
	"public_key" text NOT NULL,
	"private_key_enc" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "invitation" ADD COLUMN "locale" text DEFAULT 'en' NOT NULL;--> statement-breakpoint
ALTER TABLE "booking_revision" ADD COLUMN "actor_type" text DEFAULT nullif(current_setting('app.actor_type', true), '');--> statement-breakpoint
ALTER TABLE "maintenance_issue" ADD COLUMN "assigned_by" uuid;--> statement-breakpoint
ALTER TABLE "maintenance_issue" ADD COLUMN "told_assignee_id" uuid;--> statement-breakpoint
ALTER TABLE "maintenance_issue" ADD COLUMN "outcome" text;--> statement-breakpoint
ALTER TABLE "maintenance_issue" ADD COLUMN "closed_by" uuid;--> statement-breakpoint
ALTER TABLE "payment" ADD COLUMN "actor_type" text DEFAULT nullif(current_setting('app.actor_type', true), '');--> statement-breakpoint
ALTER TABLE "turnover_task" ADD COLUMN "assigned_by" uuid;--> statement-breakpoint
ALTER TABLE "turnover_task" ADD COLUMN "told" jsonb;--> statement-breakpoint
ALTER TABLE "turnover_task" ADD COLUMN "done_by" uuid;--> statement-breakpoint
ALTER TABLE "payment_schedule" ADD COLUMN "tried_by" uuid;--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_property_id_property_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."property"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_settings" ADD CONSTRAINT "notification_settings_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_settings" ADD CONSTRAINT "notification_settings_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_watch" ADD CONSTRAINT "notification_watch_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_device" ADD CONSTRAINT "push_device_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_device" ADD CONSTRAINT "push_device_session_id_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."session"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "notification_once_idx" ON "notification" USING btree ("org_id","user_id","dedupe_key");--> statement-breakpoint
CREATE INDEX "notification_list_idx" ON "notification" USING btree ("org_id","user_id","created_at");--> statement-breakpoint
CREATE INDEX "notification_unseen_idx" ON "notification" USING btree ("org_id","user_id") WHERE seen_at is null and settled_at is null;--> statement-breakpoint
CREATE INDEX "notification_push_idx" ON "notification" USING btree ("push_at") WHERE push_at is not null;--> statement-breakpoint
CREATE INDEX "notification_mail_idx" ON "notification" USING btree ("mail_at") WHERE mail_at is not null;--> statement-breakpoint
CREATE INDEX "notification_unsettled_idx" ON "notification" USING btree ("org_id","kind","subject_id") WHERE settled_at is null;--> statement-breakpoint
CREATE INDEX "push_device_user_idx" ON "push_device" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "push_device_session_idx" ON "push_device" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "booking_revision_received_idx" ON "booking_revision" USING btree ("org_id","received_at");--> statement-breakpoint
CREATE INDEX "channel_event_p1_idx" ON "channel_event" USING btree ("org_id","occurred_at") WHERE severity = 'p1';--> statement-breakpoint
CREATE INDEX "maintenance_issue_assignee_idx" ON "maintenance_issue" USING btree ("assignee_id") WHERE assignee_id is not null;--> statement-breakpoint
CREATE INDEX "maintenance_issue_org_idx" ON "maintenance_issue" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "payment_received_idx" ON "payment" USING btree ("org_id","received_at");--> statement-breakpoint
CREATE INDEX "turnover_task_org_date_idx" ON "turnover_task" USING btree ("org_id","date");--> statement-breakpoint
CREATE INDEX "unit_block_owner_idx" ON "unit_block" USING btree ("org_id","created_at") WHERE owner_id is not null;--> statement-breakpoint
CREATE INDEX "booking_request_open_idx" ON "booking_request" USING btree ("respond_by") WHERE state = 'open';--> statement-breakpoint
CREATE INDEX "message_thread_due_idx" ON "message_thread" USING btree ("first_response_due_at") WHERE first_response_due_at is not null;--> statement-breakpoint
CREATE INDEX "owner_payout_failed_idx" ON "owner_payout" USING btree ("org_id","updated_at") WHERE state = 'failed';--> statement-breakpoint
CREATE INDEX "payment_schedule_refused_idx" ON "payment_schedule" USING btree ("org_id","asked_at") WHERE attempts > 0;--> statement-breakpoint
ALTER TABLE "notification" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "notification" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "notification" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
ALTER TABLE "notification_settings" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "notification_settings" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "notification_settings" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
ALTER TABLE "notification_watch" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "notification_watch" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "notification_watch" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "notification", "notification_settings", "notification_watch", "push_device" TO pms_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON "push_key" TO pms_app;
--> statement-breakpoint
ALTER TABLE "push_key" ADD CONSTRAINT push_key_one CHECK (id = 'vapid');
--> statement-breakpoint
-- Everybody knows the work they already have: only what changes from here on is told.
UPDATE "turnover_task" SET told = jsonb_build_object('who', assignee_id, 'date', date, 'from', window_from, 'to', window_to, 'sameDay', is_same_day)
	WHERE assignee_id IS NOT NULL AND state IN ('assigned', 'accepted');
--> statement-breakpoint
UPDATE "maintenance_issue" SET told_assignee_id = assignee_id WHERE assignee_id IS NOT NULL;
