CREATE TABLE "payment_attempt" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"intent_id" text,
	"amount_minor" bigint NOT NULL,
	"currency" text NOT NULL,
	"method" text DEFAULT '' NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"reason" text,
	"started_at" timestamp with time zone NOT NULL,
	"check_at" timestamp with time zone,
	"payment_id" uuid
);
--> statement-breakpoint
CREATE TABLE "payment_request" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"booking_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"label" text,
	"amount_minor" bigint,
	"currency" text NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"token_hash" text NOT NULL,
	"token_enc" text NOT NULL,
	"schedule_id" uuid,
	"remind" boolean DEFAULT true NOT NULL,
	"sent_at" timestamp with time zone,
	"seen_at" timestamp with time zone,
	"reminded_at" timestamp with time zone,
	"told_at" timestamp with time zone,
	"paid_at" timestamp with time zone,
	"paid_minor" bigint,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_request_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
ALTER TABLE "payment_schedule" ADD COLUMN "trigger" text DEFAULT 'confirmation' NOT NULL;--> statement-breakpoint
ALTER TABLE "payment_schedule" ADD COLUMN "offset_days" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "payment_schedule" ADD COLUMN "amount_kind" text DEFAULT 'fixed' NOT NULL;--> statement-breakpoint
ALTER TABLE "payment_schedule" ADD COLUMN "amount_value" integer;--> statement-breakpoint
ALTER TABLE "payment_schedule" ADD COLUMN "tried_on" date;--> statement-breakpoint
ALTER TABLE "payment_attempt" ADD CONSTRAINT "payment_attempt_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_attempt" ADD CONSTRAINT "payment_attempt_request_id_payment_request_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."payment_request"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_request" ADD CONSTRAINT "payment_request_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_request" ADD CONSTRAINT "payment_request_property_id_property_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."property"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_request" ADD CONSTRAINT "payment_request_booking_id_booking_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."booking"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_request" ADD CONSTRAINT "payment_request_schedule_id_payment_schedule_id_fk" FOREIGN KEY ("schedule_id") REFERENCES "public"."payment_schedule"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payment_attempt_number_uq" ON "payment_attempt" USING btree ("request_id","number");--> statement-breakpoint
CREATE INDEX "payment_attempt_check_idx" ON "payment_attempt" USING btree ("check_at") WHERE "payment_attempt"."state" = 'open';--> statement-breakpoint
CREATE INDEX "payment_request_booking_idx" ON "payment_request" USING btree ("booking_id");--> statement-breakpoint
CREATE INDEX "payment_request_property_idx" ON "payment_request" USING btree ("property_id");--> statement-breakpoint
CREATE INDEX "payment_request_waiting_idx" ON "payment_request" USING btree ("org_id","sent_at") WHERE "payment_request"."state" = 'open';--> statement-breakpoint
CREATE UNIQUE INDEX "payment_request_balance_uq" ON "payment_request" USING btree ("booking_id") WHERE "payment_request"."state" = 'open' and "payment_request"."kind" = 'balance';--> statement-breakpoint
CREATE UNIQUE INDEX "payment_request_schedule_uq" ON "payment_request" USING btree ("schedule_id") WHERE "payment_request"."state" <> 'withdrawn';
--> statement-breakpoint
ALTER TABLE "payment_request" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "payment_request" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "payment_request" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "payment_request" TO pms_app;
--> statement-breakpoint
ALTER TABLE "payment_attempt" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "payment_attempt" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "payment_attempt" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "payment_attempt" TO pms_app;
