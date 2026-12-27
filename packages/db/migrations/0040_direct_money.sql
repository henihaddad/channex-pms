CREATE TABLE "booking_terms" (
	"booking_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"pets" integer DEFAULT 0 NOT NULL,
	"fees" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"waived" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"extras" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"taxes" jsonb NOT NULL,
	"discount" jsonb,
	"rules" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"ask_guest" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DROP INDEX "payment_schedule_booking_rule_idx";--> statement-breakpoint
ALTER TABLE "payment" ADD COLUMN "refund_of" uuid;--> statement-breakpoint
ALTER TABLE "booking_hold" ADD COLUMN "pets" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "booking_hold" ADD COLUMN "terms" jsonb;--> statement-breakpoint
ALTER TABLE "payment_schedule" ADD COLUMN "kind" text DEFAULT 'rule' NOT NULL;--> statement-breakpoint
ALTER TABLE "payment_schedule" ADD COLUMN "note" text;--> statement-breakpoint
ALTER TABLE "payment_schedule" ADD COLUMN "requested_by" uuid;--> statement-breakpoint
ALTER TABLE "payment_schedule" ADD COLUMN "link_token_hash" text;--> statement-breakpoint
ALTER TABLE "payment_schedule" ADD COLUMN "link_token_enc" text;--> statement-breakpoint
ALTER TABLE "payment_schedule" ADD COLUMN "intent_id" text;--> statement-breakpoint
ALTER TABLE "payment_schedule" ADD COLUMN "intent_minor" integer;--> statement-breakpoint
ALTER TABLE "payment_schedule" ADD COLUMN "intent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payment_schedule" ADD COLUMN "asked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payment_schedule" ADD COLUMN "asks" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "booking_terms" ADD CONSTRAINT "booking_terms_booking_id_booking_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."booking"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "booking_terms" ADD CONSTRAINT "booking_terms_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment" ADD CONSTRAINT "payment_refund_of_payment_id_fk" FOREIGN KEY ("refund_of") REFERENCES "public"."payment"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payment_refund_of_idx" ON "payment" USING btree ("refund_of") WHERE refund_of is not null;--> statement-breakpoint
CREATE INDEX "payment_schedule_booking_idx" ON "payment_schedule" USING btree ("booking_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_schedule_open_rule_idx" ON "payment_schedule" USING btree ("booking_id","rule_id","due_on") WHERE state = 'scheduled';--> statement-breakpoint
ALTER TABLE "payment_schedule" ADD CONSTRAINT "payment_schedule_link_token_hash_unique" UNIQUE("link_token_hash");--> statement-breakpoint
ALTER TABLE "booking_terms" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "booking_terms" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "booking_terms" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "booking_terms" TO pms_app;
--> statement-breakpoint
ALTER TABLE "booking_terms" ADD CONSTRAINT booking_terms_pets CHECK (pets >= 0);
--> statement-breakpoint
ALTER TABLE "booking_hold" ADD CONSTRAINT booking_hold_pets CHECK (pets >= 0);
--> statement-breakpoint
-- money that went back is an entry of its own, always negative
ALTER TABLE "payment" ADD CONSTRAINT payment_refund_is_negative CHECK (refund_of IS NULL OR amount_minor < 0);
--> statement-breakpoint
ALTER TABLE "payment_schedule" ADD CONSTRAINT payment_schedule_kind CHECK (kind = 'rule' OR (kind = 'request' AND rule_id IS NULL));
--> statement-breakpoint
ALTER TABLE "payment_schedule" ADD CONSTRAINT payment_schedule_link CHECK ((link_token_hash IS NULL) = (link_token_enc IS NULL));
