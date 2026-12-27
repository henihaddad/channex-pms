CREATE TABLE "stay_extra" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"booking_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"extra_id" uuid,
	"name" text,
	"quantity" integer DEFAULT 1 NOT NULL,
	"day" date,
	"time" text,
	"side" text,
	"nightly" jsonb,
	"amount_minor" bigint NOT NULL,
	"vat_minor" bigint DEFAULT 0 NOT NULL,
	"city_tax_minor" bigint DEFAULT 0 NOT NULL,
	"currency" text NOT NULL,
	"state" text NOT NULL,
	"source" text NOT NULL,
	"closes_night" boolean DEFAULT false NOT NULL,
	"block_id" uuid,
	"folio_line_id" uuid,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	"decided_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "stay_offer_settings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"property_id" uuid,
	"settings" jsonb NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stay_offer_settings_scope" UNIQUE NULLS NOT DISTINCT("org_id","property_id")
);
--> statement-breakpoint
ALTER TABLE "extra" ADD COLUMN "needs_confirmation" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "guest_session" ADD COLUMN "token_enc" text;--> statement-breakpoint
ALTER TABLE "stay_extra" ADD CONSTRAINT "stay_extra_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stay_extra" ADD CONSTRAINT "stay_extra_property_id_property_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."property"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stay_extra" ADD CONSTRAINT "stay_extra_booking_id_booking_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."booking"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stay_extra" ADD CONSTRAINT "stay_extra_extra_id_extra_id_fk" FOREIGN KEY ("extra_id") REFERENCES "public"."extra"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stay_extra" ADD CONSTRAINT "stay_extra_block_id_unit_block_id_fk" FOREIGN KEY ("block_id") REFERENCES "public"."unit_block"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stay_offer_settings" ADD CONSTRAINT "stay_offer_settings_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stay_offer_settings" ADD CONSTRAINT "stay_offer_settings_property_id_property_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."property"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "stay_extra_booking_idx" ON "stay_extra" USING btree ("booking_id");--> statement-breakpoint
CREATE INDEX "stay_extra_property_idx" ON "stay_extra" USING btree ("property_id","requested_at");--> statement-breakpoint
CREATE INDEX "stay_extra_open_idx" ON "stay_extra" USING btree ("org_id","requested_at") WHERE "stay_extra"."state" = 'requested';--> statement-breakpoint
CREATE UNIQUE INDEX "stay_extra_one_time_idx" ON "stay_extra" USING btree ("booking_id","kind","day") WHERE "stay_extra"."state" in ('requested', 'confirmed') and "stay_extra"."kind" in ('early_check_in', 'late_check_out');
--> statement-breakpoint
ALTER TABLE "stay_extra" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "stay_extra" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "stay_extra" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "stay_extra" TO pms_app;
--> statement-breakpoint
ALTER TABLE "stay_offer_settings" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "stay_offer_settings" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "stay_offer_settings" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "stay_offer_settings" TO pms_app;
