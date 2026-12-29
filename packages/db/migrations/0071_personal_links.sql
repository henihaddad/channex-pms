CREATE TABLE "personal_link" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"token_enc" text NOT NULL,
	"phone" text,
	"email" text,
	"seen_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "personal_link_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "clean_photo" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"item_key" text,
	"issue_id" uuid,
	"bytes" "bytea" NOT NULL,
	"size" integer NOT NULL,
	"sha256" text NOT NULL,
	"taken_by" uuid,
	"taken_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "clean_photo_once" UNIQUE NULLS NOT DISTINCT("task_id","item_key","issue_id","sha256")
);
--> statement-breakpoint
ALTER TABLE "user" ALTER COLUMN "email" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "push_device" ALTER COLUMN "session_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "turnover_task" ADD COLUMN "declined" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "personal_link" ADD CONSTRAINT "personal_link_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personal_link" ADD CONSTRAINT "personal_link_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clean_photo" ADD CONSTRAINT "clean_photo_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clean_photo" ADD CONSTRAINT "clean_photo_task_id_turnover_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."turnover_task"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clean_photo" ADD CONSTRAINT "clean_photo_issue_id_maintenance_issue_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."maintenance_issue"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "personal_link_org_idx" ON "personal_link" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "clean_photo_issue_idx" ON "clean_photo" USING btree ("issue_id") WHERE "clean_photo"."issue_id" is not null;--> statement-breakpoint
CREATE INDEX "clean_photo_age_idx" ON "clean_photo" USING btree ("created_at");
--> statement-breakpoint
ALTER TABLE "personal_link" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "personal_link" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "personal_link" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "personal_link" TO pms_app;
--> statement-breakpoint
ALTER TABLE "clean_photo" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "clean_photo" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "clean_photo" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "clean_photo" TO pms_app;
