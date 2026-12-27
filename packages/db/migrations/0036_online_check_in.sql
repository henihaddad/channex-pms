CREATE TABLE "check_in_settings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"property_id" uuid,
	"settings" jsonb NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "check_in_settings_scope" UNIQUE NULLS NOT DISTINCT("org_id","property_id")
);
--> statement-breakpoint
CREATE TABLE "registration_establishment" (
	"property_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"data" jsonb NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "registration_filing" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"booking_id" uuid NOT NULL,
	"authority" text NOT NULL,
	"file_number" integer,
	"people" integer NOT NULL,
	"fingerprint" text NOT NULL,
	"filed_at" timestamp with time zone NOT NULL,
	"filed_by" uuid,
	CONSTRAINT "registration_filing_stay" UNIQUE("booking_id","authority")
);
--> statement-breakpoint
CREATE TABLE "stay_agreement" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"booking_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"text_enc" text NOT NULL,
	"text_hash" text NOT NULL,
	"signer_enc" text NOT NULL,
	"signature_enc" text,
	"ip_enc" text,
	"user_agent" text,
	"arrival_date" date NOT NULL,
	"departure_date" date NOT NULL,
	"signed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "stay_person" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"booking_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"person_enc" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "pre_checkin" ADD COLUMN "arrival_unknown" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "pre_checkin" ADD COLUMN "coming" integer;--> statement-breakpoint
ALTER TABLE "pre_checkin" ADD COLUMN "party" text;--> statement-breakpoint
ALTER TABLE "pre_checkin" ADD COLUMN "authority" text;--> statement-breakpoint
ALTER TABLE "pre_checkin" ADD COLUMN "code_released_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "pre_checkin" ADD COLUMN "code_released_by" uuid;--> statement-breakpoint
ALTER TABLE "pre_checkin" ADD COLUMN "code_free_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "pre_checkin" ADD COLUMN "link_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "pre_checkin" ADD COLUMN "forgotten_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "check_in_settings" ADD CONSTRAINT "check_in_settings_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "check_in_settings" ADD CONSTRAINT "check_in_settings_property_id_property_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."property"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "registration_establishment" ADD CONSTRAINT "registration_establishment_property_id_property_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."property"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "registration_establishment" ADD CONSTRAINT "registration_establishment_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "registration_filing" ADD CONSTRAINT "registration_filing_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "registration_filing" ADD CONSTRAINT "registration_filing_property_id_property_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."property"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "registration_filing" ADD CONSTRAINT "registration_filing_booking_id_booking_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."booking"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stay_agreement" ADD CONSTRAINT "stay_agreement_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stay_agreement" ADD CONSTRAINT "stay_agreement_booking_id_booking_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."booking"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stay_person" ADD CONSTRAINT "stay_person_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stay_person" ADD CONSTRAINT "stay_person_booking_id_booking_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."booking"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "registration_filing_property_idx" ON "registration_filing" USING btree ("property_id","file_number");--> statement-breakpoint
CREATE INDEX "stay_agreement_booking_idx" ON "stay_agreement" USING btree ("booking_id","signed_at");--> statement-breakpoint
CREATE INDEX "stay_person_booking_idx" ON "stay_person" USING btree ("booking_id","position");
--> statement-breakpoint
ALTER TABLE "check_in_settings" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "check_in_settings" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "check_in_settings" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "check_in_settings" TO pms_app;
--> statement-breakpoint
ALTER TABLE "registration_establishment" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "registration_establishment" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "registration_establishment" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "registration_establishment" TO pms_app;
--> statement-breakpoint
ALTER TABLE "stay_person" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "stay_person" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "stay_person" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "stay_person" TO pms_app;
--> statement-breakpoint
ALTER TABLE "stay_agreement" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "stay_agreement" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "stay_agreement" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "stay_agreement" TO pms_app;
--> statement-breakpoint
ALTER TABLE "registration_filing" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "registration_filing" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "registration_filing" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "registration_filing" TO pms_app;
