CREATE TABLE "autopilot_decision" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"action" text NOT NULL,
	"state" text NOT NULL,
	"reason" text,
	"topics" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"missing" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"language" text,
	"partial" boolean DEFAULT false NOT NULL,
	"detail_enc" text NOT NULL,
	"draft_enc" text,
	"send_after" timestamp with time zone,
	"sent_message_id" uuid,
	"issue_id" uuid,
	"edited" boolean,
	"verdict" text,
	"settled_by" uuid,
	"settled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "autopilot_settings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"property_id" uuid,
	"mode" text DEFAULT 'off' NOT NULL,
	"topics" jsonb NOT NULL,
	"only_from" text,
	"only_to" text,
	"wait_minutes" integer DEFAULT 2 NOT NULL,
	"open_issues" boolean DEFAULT true NOT NULL,
	"acknowledge" boolean DEFAULT true NOT NULL,
	"other_language" boolean DEFAULT false NOT NULL,
	"signature" text DEFAULT '' NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "autopilot_settings_scope" UNIQUE NULLS NOT DISTINCT("org_id","property_id")
);
--> statement-breakpoint
ALTER TABLE "stay_state" ADD COLUMN "guest_left_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "message" ADD COLUMN "is_holding" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "message_thread" ADD COLUMN "autopilot_paused_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "autopilot_decision" ADD CONSTRAINT "autopilot_decision_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "autopilot_decision" ADD CONSTRAINT "autopilot_decision_property_id_property_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."property"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "autopilot_decision" ADD CONSTRAINT "autopilot_decision_thread_id_message_thread_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."message_thread"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "autopilot_decision" ADD CONSTRAINT "autopilot_decision_message_id_message_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."message"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "autopilot_decision" ADD CONSTRAINT "autopilot_decision_sent_message_id_message_id_fk" FOREIGN KEY ("sent_message_id") REFERENCES "public"."message"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "autopilot_decision" ADD CONSTRAINT "autopilot_decision_issue_id_maintenance_issue_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."maintenance_issue"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "autopilot_settings" ADD CONSTRAINT "autopilot_settings_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "autopilot_settings" ADD CONSTRAINT "autopilot_settings_property_id_property_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."property"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "autopilot_decision_message_idx" ON "autopilot_decision" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX "autopilot_decision_thread_idx" ON "autopilot_decision" USING btree ("thread_id","created_at");--> statement-breakpoint
CREATE INDEX "autopilot_decision_org_idx" ON "autopilot_decision" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "autopilot_decision_due_idx" ON "autopilot_decision" USING btree ("org_id","send_after") WHERE state = 'waiting';--> statement-breakpoint
CREATE INDEX "autopilot_decision_property_idx" ON "autopilot_decision" USING btree ("property_id");
--> statement-breakpoint
ALTER TABLE "autopilot_settings" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "autopilot_settings" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "autopilot_settings" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "autopilot_settings" TO pms_app;
--> statement-breakpoint
ALTER TABLE "autopilot_decision" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "autopilot_decision" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "autopilot_decision" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "autopilot_decision" TO pms_app;
--> statement-breakpoint
ALTER TABLE "autopilot_settings" ADD CONSTRAINT autopilot_settings_mode CHECK (mode IN ('off', 'draft', 'send') AND wait_minutes BETWEEN 0 AND 60 AND (only_from IS NULL) = (only_to IS NULL));
--> statement-breakpoint
ALTER TABLE "autopilot_decision" ADD CONSTRAINT autopilot_decision_state CHECK (action IN ('answer', 'hold', 'close') AND state IN ('waiting', 'ready', 'held', 'sent', 'used', 'stopped', 'passed', 'closed') AND (verdict IS NULL OR verdict IN ('right', 'wrong')) AND (state <> 'waiting' OR send_after IS NOT NULL));
