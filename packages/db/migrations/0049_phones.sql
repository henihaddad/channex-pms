CREATE TABLE "phone_notice" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"key" text NOT NULL,
	"property_id" uuid,
	"path" text NOT NULL,
	"facts" jsonb NOT NULL,
	"state" text DEFAULT 'waiting' NOT NULL,
	"why" text,
	"due_at" timestamp with time zone NOT NULL,
	"tries" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"settled_at" timestamp with time zone,
	CONSTRAINT "phone_notice_once" UNIQUE("org_id","person_id","key")
);
--> statement-breakpoint
CREATE TABLE "phone_setting" (
	"org_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"bookings" boolean NOT NULL,
	"changes" boolean NOT NULL,
	"messages" boolean NOT NULL,
	"notices" boolean NOT NULL,
	"names" boolean NOT NULL,
	"quiet_from" text,
	"quiet_to" text,
	"timezone" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "phone_setting_org_id_user_id_pk" PRIMARY KEY("org_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "push_device" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"person_kind" text NOT NULL,
	"person_id" uuid NOT NULL,
	"subscription_enc" text NOT NULL,
	"endpoint_hash" text NOT NULL,
	"label" text NOT NULL,
	"browser" text,
	"last_ok_at" timestamp with time zone,
	"silent_since" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "push_device_once" UNIQUE("org_id","endpoint_hash","person_kind")
);
--> statement-breakpoint
ALTER TABLE "phone_notice" ADD CONSTRAINT "phone_notice_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phone_notice" ADD CONSTRAINT "phone_notice_property_id_property_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."property"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phone_setting" ADD CONSTRAINT "phone_setting_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phone_setting" ADD CONSTRAINT "phone_setting_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_device" ADD CONSTRAINT "push_device_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "phone_notice_due_idx" ON "phone_notice" USING btree ("due_at") WHERE "phone_notice"."state" = 'waiting';--> statement-breakpoint
CREATE INDEX "phone_notice_person_idx" ON "phone_notice" USING btree ("org_id","person_id","created_at");--> statement-breakpoint
CREATE INDEX "phone_notice_property_idx" ON "phone_notice" USING btree ("property_id");--> statement-breakpoint
CREATE INDEX "push_device_person_idx" ON "push_device" USING btree ("org_id","person_id");--> statement-breakpoint
CREATE INDEX "push_device_browser_idx" ON "push_device" USING btree ("browser") WHERE "push_device"."browser" is not null;--> statement-breakpoint
ALTER TABLE "phone_notice" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "phone_notice" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "phone_notice" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "phone_notice" TO pms_app;
--> statement-breakpoint
ALTER TABLE "phone_setting" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "phone_setting" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "phone_setting" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "phone_setting" TO pms_app;
--> statement-breakpoint
ALTER TABLE "push_device" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "push_device" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "push_device" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "push_device" TO pms_app;
