-- Guest money (spec 08 §8.9, §8.9b; spec 10 §10.4c, §10.4d): payment plans in place of single rules
-- (rules stay readable), the terms a booking's instalments were agreed on, a refund that names the
-- payment it gives back, one row per try at taking money (written before the card processor is
-- asked), who was asked to pay and when, and damage deposits, which are never a payment of the
-- stay. Rows written before keep working: no backfill.
CREATE TABLE "deposit" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"booking_id" uuid NOT NULL,
	"amount_minor" bigint NOT NULL,
	"currency" text NOT NULL,
	"opens_days_before" integer NOT NULL,
	"return_days_after" integer NOT NULL,
	"state" text DEFAULT 'asked' NOT NULL,
	"how" text,
	"provider_ref" text,
	"held_at" timestamp with time zone,
	"return_on" date,
	"kept_minor" bigint DEFAULT 0 NOT NULL,
	"damage_minor" bigint DEFAULT 0 NOT NULL,
	"reason" text,
	"last_error" text,
	"settled_by" text,
	"settled_at" timestamp with time zone,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payment_attempt" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"booking_id" uuid NOT NULL,
	"purpose" text DEFAULT 'stay' NOT NULL,
	"deposit_id" uuid,
	"amount_minor" bigint NOT NULL,
	"currency" text NOT NULL,
	"provider" text NOT NULL,
	"intent_ref" text,
	"next_action" text,
	"state" text DEFAULT 'open' NOT NULL,
	"failure" text,
	"source" text NOT NULL,
	"keep_card" boolean DEFAULT false NOT NULL,
	"payment_id" uuid,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"settled_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "payment_request" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"booking_id" uuid NOT NULL,
	"kind" text DEFAULT 'ask' NOT NULL,
	"amount_minor" bigint NOT NULL,
	"currency" text NOT NULL,
	"message_id" uuid,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payment_plan" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"parts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"keep_card" boolean DEFAULT true NOT NULL,
	"deposit" jsonb,
	"currency" text,
	"property_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"channels" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "payment_instrument" ADD COLUMN "provider" text;--> statement-breakpoint
ALTER TABLE "payment_instrument" ADD COLUMN "customer_ref" text;--> statement-breakpoint
ALTER TABLE "payment_instrument" ADD COLUMN "consent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payment" ADD COLUMN "refund_of" uuid;--> statement-breakpoint
ALTER TABLE "payment_schedule" ADD COLUMN "terms" jsonb;--> statement-breakpoint
ALTER TABLE "payment_schedule" ADD COLUMN "position" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
DROP INDEX "payment_schedule_booking_rule_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "payment_schedule_place_idx" ON "payment_schedule" USING btree ("booking_id","rule_id","position");--> statement-breakpoint
ALTER TABLE "deposit" ADD CONSTRAINT "deposit_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deposit" ADD CONSTRAINT "deposit_booking_id_booking_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."booking"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_attempt" ADD CONSTRAINT "payment_attempt_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_attempt" ADD CONSTRAINT "payment_attempt_booking_id_booking_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."booking"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_attempt" ADD CONSTRAINT "payment_attempt_deposit_id_deposit_id_fk" FOREIGN KEY ("deposit_id") REFERENCES "public"."deposit"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_attempt" ADD CONSTRAINT "payment_attempt_payment_id_payment_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payment"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_request" ADD CONSTRAINT "payment_request_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_request" ADD CONSTRAINT "payment_request_booking_id_booking_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."booking"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_plan" ADD CONSTRAINT "payment_plan_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payment_plan_org_idx" ON "payment_plan" USING btree ("org_id","position");--> statement-breakpoint
CREATE INDEX "deposit_booking_idx" ON "deposit" USING btree ("booking_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "deposit_asked_idx" ON "deposit" USING btree ("booking_id") WHERE state = 'asked';--> statement-breakpoint
CREATE INDEX "deposit_return_idx" ON "deposit" USING btree ("return_on") WHERE state in ('held', 'settling');--> statement-breakpoint
CREATE INDEX "deposit_org_idx" ON "deposit" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "payment_attempt_booking_idx" ON "payment_attempt" USING btree ("booking_id","created_at");--> statement-breakpoint
CREATE INDEX "payment_attempt_open_idx" ON "payment_attempt" USING btree ("created_at") WHERE state = 'open';--> statement-breakpoint
CREATE INDEX "payment_attempt_deposit_idx" ON "payment_attempt" USING btree ("deposit_id");--> statement-breakpoint
CREATE INDEX "payment_attempt_payment_idx" ON "payment_attempt" USING btree ("payment_id");--> statement-breakpoint
CREATE INDEX "payment_attempt_org_idx" ON "payment_attempt" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "payment_request_booking_idx" ON "payment_request" USING btree ("booking_id","created_at");--> statement-breakpoint
CREATE INDEX "payment_request_org_idx" ON "payment_request" USING btree ("org_id");--> statement-breakpoint
ALTER TABLE "payment" ADD CONSTRAINT "payment_refund_of_payment_id_fk" FOREIGN KEY ("refund_of") REFERENCES "public"."payment"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payment_refund_of_idx" ON "payment" USING btree ("refund_of");--> statement-breakpoint
CREATE INDEX "payment_refunding_idx" ON "payment" USING btree ("received_at") WHERE state = 'refunding';
--> statement-breakpoint
ALTER TABLE "deposit" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "deposit" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "deposit" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "deposit" TO pms_app;
--> statement-breakpoint
ALTER TABLE "payment_attempt" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "payment_attempt" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "payment_attempt" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "payment_attempt" TO pms_app;
--> statement-breakpoint
ALTER TABLE "payment_request" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "payment_request" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "payment_request" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "payment_request" TO pms_app;
--> statement-breakpoint
ALTER TABLE "payment_plan" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "payment_plan" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "payment_plan" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "payment_plan" TO pms_app;
--> statement-breakpoint
ALTER TABLE "payment_plan" ADD CONSTRAINT payment_plan_shape CHECK (
  jsonb_typeof(parts) = 'array' AND jsonb_array_length(parts) <= 6
  AND jsonb_typeof(property_ids) = 'array' AND jsonb_typeof(channels) = 'array'
);
--> statement-breakpoint
ALTER TABLE "deposit" ADD CONSTRAINT deposit_shape CHECK (
  amount_minor > 0
  AND state IN ('asked', 'held', 'settling', 'returned', 'kept', 'part_kept', 'waived', 'lapsed')
  AND (how IS NULL OR how IN ('hold', 'charge', 'cash'))
  AND (state NOT IN ('held', 'settling') OR (how IS NOT NULL AND held_at IS NOT NULL AND return_on IS NOT NULL))
  AND kept_minor BETWEEN 0 AND amount_minor
  AND damage_minor >= kept_minor
  AND (damage_minor = 0 OR state IN ('settling', 'kept', 'part_kept', 'lapsed'))
  AND opens_days_before BETWEEN 0 AND 365
  AND return_days_after BETWEEN 0 AND 60
);
--> statement-breakpoint
ALTER TABLE "payment_attempt" ADD CONSTRAINT payment_attempt_shape CHECK (
  amount_minor > 0
  AND purpose IN ('stay', 'deposit')
  AND (purpose = 'stay' OR deposit_id IS NOT NULL)
  AND state IN ('open', 'paid', 'failed', 'dropped')
  AND source IN ('guest', 'auto', 'staff')
);
--> statement-breakpoint
ALTER TABLE "payment_request" ADD CONSTRAINT payment_request_shape CHECK (
  amount_minor > 0 AND kind IN ('ask', 'notice', 'deposit')
);
