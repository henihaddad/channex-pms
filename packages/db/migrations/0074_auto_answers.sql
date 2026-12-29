-- Automatic answers (spec 09 §9.2b): what became of each time a guest waited, and the conversations
-- in which people answer.
CREATE TABLE "auto_answer" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"state" text NOT NULL,
	"reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"asks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"language" text,
	"unsure_enc" text,
	"due_at" timestamp with time zone,
	"sent_message_id" uuid,
	"wrong_at" timestamp with time zone,
	"wrong_by" uuid,
	"settled_by" uuid,
	"settled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "auto_answer_state" CHECK (state in ('waiting', 'sent', 'left', 'closed', 'passed', 'stopped')),
	CONSTRAINT "auto_answer_shape" CHECK ((state = 'waiting') = (due_at is not null) and (state = 'left') = (reasons <> '[]'::jsonb) and (state = 'sent' or (sent_message_id is null and wrong_at is null)))
);
--> statement-breakpoint
ALTER TABLE "message_thread" ADD COLUMN "by_hand" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "auto_answer" ADD CONSTRAINT "auto_answer_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auto_answer" ADD CONSTRAINT "auto_answer_property_id_property_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."property"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auto_answer" ADD CONSTRAINT "auto_answer_thread_id_message_thread_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."message_thread"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auto_answer" ADD CONSTRAINT "auto_answer_message_id_message_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."message"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auto_answer" ADD CONSTRAINT "auto_answer_sent_message_id_message_id_fk" FOREIGN KEY ("sent_message_id") REFERENCES "public"."message"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "auto_answer_message_idx" ON "auto_answer" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX "auto_answer_thread_idx" ON "auto_answer" USING btree ("thread_id","created_at");--> statement-breakpoint
CREATE INDEX "auto_answer_org_idx" ON "auto_answer" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "auto_answer_property_idx" ON "auto_answer" USING btree ("property_id");--> statement-breakpoint
CREATE INDEX "auto_answer_due_idx" ON "auto_answer" USING btree ("due_at") WHERE state = 'waiting';--> statement-breakpoint
CREATE INDEX "auto_answer_sent_idx" ON "auto_answer" USING btree ("sent_message_id") WHERE sent_message_id is not null;--> statement-breakpoint
ALTER TABLE "auto_answer" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "auto_answer" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "auto_answer" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "auto_answer" TO pms_app;
