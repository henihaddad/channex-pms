CREATE TABLE "channel_markup" (
	"connection_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"bps" integer NOT NULL,
	"taken_bps" integer,
	"state" text DEFAULT 'sending' NOT NULL,
	"error" text,
	"asked_by" text NOT NULL,
	"asked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"settled_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "channel_markup" ADD CONSTRAINT "channel_markup_connection_id_channel_connection_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."channel_connection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_markup" ADD CONSTRAINT "channel_markup_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "channel_markup_org_idx" ON "channel_markup" USING btree ("org_id");--> statement-breakpoint
ALTER TABLE "channel_markup" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "channel_markup" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "channel_markup" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "channel_markup" TO pms_app;
--> statement-breakpoint
ALTER TABLE "channel_markup" ADD CONSTRAINT channel_markup_state CHECK (state IN ('sending', 'same', 'refused'));
--> statement-breakpoint
ALTER TABLE "channel_markup" ADD CONSTRAINT channel_markup_settled CHECK ((state = 'sending') = (settled_at IS NULL));
--> statement-breakpoint
ALTER TABLE "channel_markup" ADD CONSTRAINT channel_markup_range CHECK (bps BETWEEN 0 AND 10000 AND (taken_bps IS NULL OR taken_bps BETWEEN 0 AND 10000));
