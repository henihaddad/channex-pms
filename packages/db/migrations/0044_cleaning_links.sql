CREATE TABLE "clean_photo" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"item_key" text,
	"issue_id" uuid,
	"bytes" "bytea" NOT NULL,
	"size" integer NOT NULL,
	"sha256" text NOT NULL,
	"taken_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "clean_photo_once" UNIQUE NULLS NOT DISTINCT("task_id","item_key","sha256")
);
--> statement-breakpoint
CREATE TABLE "cleaner" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"email" text,
	"phone" text,
	"language" text DEFAULT 'en' NOT NULL,
	"token_hash" text NOT NULL,
	"token_enc" text NOT NULL,
	"seen_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "cleaner_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "home_cleaning" (
	"property_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"assignee_id" uuid,
	"access_enc" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "turnover_task" ADD COLUMN "declined" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "clean_photo" ADD CONSTRAINT "clean_photo_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clean_photo" ADD CONSTRAINT "clean_photo_task_id_turnover_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."turnover_task"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clean_photo" ADD CONSTRAINT "clean_photo_issue_id_maintenance_issue_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."maintenance_issue"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cleaner" ADD CONSTRAINT "cleaner_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cleaner" ADD CONSTRAINT "cleaner_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "home_cleaning" ADD CONSTRAINT "home_cleaning_property_id_property_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."property"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "home_cleaning" ADD CONSTRAINT "home_cleaning_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "clean_photo_issue_idx" ON "clean_photo" USING btree ("issue_id") WHERE "clean_photo"."issue_id" is not null;--> statement-breakpoint
CREATE INDEX "clean_photo_age_idx" ON "clean_photo" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "cleaner_org_idx" ON "cleaner" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "home_cleaning_org_idx" ON "home_cleaning" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "home_cleaning_assignee_idx" ON "home_cleaning" USING btree ("assignee_id") WHERE "home_cleaning"."assignee_id" is not null;
--> statement-breakpoint
ALTER TABLE "cleaner" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "cleaner" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "cleaner" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "cleaner" TO pms_app;
--> statement-breakpoint
ALTER TABLE "home_cleaning" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "home_cleaning" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "home_cleaning" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "home_cleaning" TO pms_app;
--> statement-breakpoint
ALTER TABLE "clean_photo" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "clean_photo" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "clean_photo" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "clean_photo" TO pms_app;
