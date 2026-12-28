CREATE TABLE "booking_rules" (
	"property_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"notice_days" integer DEFAULT 0 NOT NULL,
	"notice_until" integer,
	"window_months" integer,
	"gap_nights" integer DEFAULT 0 NOT NULL,
	"keep_rooms" integer DEFAULT 0 NOT NULL,
	"release_days" integer,
	"applied" jsonb,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- Replaced by booking_rules: nothing in the product ever wrote to it or read it.
DROP TABLE "availability_rule";--> statement-breakpoint
-- One statement, so a large calendar is rewritten once and not twice.
ALTER TABLE "availability_day"
	ADD COLUMN "kept" integer DEFAULT 0 NOT NULL,
	ADD COLUMN "kept_why" text,
	ADD COLUMN "kept_direct" integer DEFAULT 0 NOT NULL,
	ADD COLUMN "open_direct" integer GENERATED ALWAYS AS (greatest(available - kept, 0)) STORED,
	ADD COLUMN "open_channels" integer GENERATED ALWAYS AS (greatest(available - kept - kept_direct, 0)) STORED;--> statement-breakpoint
ALTER TABLE "booking_rules" ADD CONSTRAINT "booking_rules_property_id_property_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."property"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "booking_rules" ADD CONSTRAINT "booking_rules_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "booking_rules_org_idx" ON "booking_rules" USING btree ("org_id");--> statement-breakpoint
ALTER TABLE "booking_rules" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "booking_rules" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "booking_rules" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "booking_rules" TO pms_app;
--> statement-breakpoint
ALTER TABLE "booking_rules" ADD CONSTRAINT booking_rules_limits CHECK (
	notice_days BETWEEN 0 AND 90
	AND (notice_until IS NULL OR notice_until BETWEEN 1 AND 23)
	AND (window_months IS NULL OR window_months BETWEEN 1 AND 24)
	AND gap_nights BETWEEN 0 AND 7
	AND keep_rooms BETWEEN 0 AND 50
	AND (release_days IS NULL OR release_days BETWEEN 1 AND 365)
);
--> statement-breakpoint
ALTER TABLE "availability_day" ADD CONSTRAINT availability_day_kept CHECK (
	kept >= 0 AND kept_direct >= 0
	AND (kept_why IS NULL OR kept_why IN ('notice', 'window', 'preparation'))
);
