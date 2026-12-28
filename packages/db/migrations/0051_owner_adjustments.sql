CREATE TABLE "owner_adjustment" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"agreement_key" uuid NOT NULL,
	"origin_statement_id" uuid,
	"statement_id" uuid,
	"text" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"currency" text NOT NULL,
	"written_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "owner_adjustment" ADD CONSTRAINT "owner_adjustment_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "owner_adjustment" ADD CONSTRAINT "owner_adjustment_origin_statement_id_owner_statement_id_fk" FOREIGN KEY ("origin_statement_id") REFERENCES "public"."owner_statement"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "owner_adjustment" ADD CONSTRAINT "owner_adjustment_statement_id_owner_statement_id_fk" FOREIGN KEY ("statement_id") REFERENCES "public"."owner_statement"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "owner_adjustment_agreement_idx" ON "owner_adjustment" USING btree ("agreement_key");--> statement-breakpoint
CREATE INDEX "owner_adjustment_statement_idx" ON "owner_adjustment" USING btree ("statement_id");--> statement-breakpoint
ALTER TABLE "owner_adjustment" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "owner_adjustment" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "owner_adjustment" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "owner_adjustment" TO pms_app;
