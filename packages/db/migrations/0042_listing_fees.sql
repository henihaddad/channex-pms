CREATE TABLE "listing_fees" (
	"connection_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"state" text DEFAULT 'sending' NOT NULL,
	"error" text,
	"asked_by" text NOT NULL,
	"asked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"settled_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "listing_fees" ADD CONSTRAINT "listing_fees_connection_id_channel_connection_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."channel_connection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listing_fees" ADD CONSTRAINT "listing_fees_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "listing_fees_org_idx" ON "listing_fees" USING btree ("org_id");--> statement-breakpoint
ALTER TABLE "listing_fees" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "listing_fees" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "listing_fees" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "listing_fees" TO pms_app;
--> statement-breakpoint
ALTER TABLE "listing_fees" ADD CONSTRAINT listing_fees_state CHECK (state IN ('sending', 'same', 'refused'));
--> statement-breakpoint
ALTER TABLE "listing_fees" ADD CONSTRAINT listing_fees_settled CHECK ((state = 'sending') = (settled_at IS NULL));
