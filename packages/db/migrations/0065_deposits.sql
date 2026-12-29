-- Damage deposits (spec 08 §8.9b): the guest's money the whole time, so they stand beside the payments of a stay and
-- not among them. What the front desk wrote down as a payment that is only held moves here, with its id.
CREATE TABLE "deposit" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"booking_id" uuid NOT NULL,
	"amount_minor" integer NOT NULL,
	"currency" text NOT NULL,
	"opens_days_before" integer NOT NULL,
	"return_days_after" integer NOT NULL,
	"state" text DEFAULT 'asked' NOT NULL,
	"how" text,
	"method" text,
	"provider_ref" text,
	"held_at" timestamp with time zone,
	"holds_until" date,
	"return_on" date,
	"damage_minor" integer DEFAULT 0 NOT NULL,
	"kept_minor" integer DEFAULT 0 NOT NULL,
	"payment_id" uuid,
	"reason" text,
	"last_error" text,
	"settled_by" uuid,
	"settled_at" timestamp with time zone,
	"link_token_hash" text,
	"link_token_enc" text,
	"asked_at" timestamp with time zone,
	"asks" integer DEFAULT 0 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "deposit_link_token_hash_unique" UNIQUE("link_token_hash"),
	CONSTRAINT "deposit_amount" CHECK (amount_minor > 0),
	CONSTRAINT "deposit_state" CHECK (state in ('asked', 'held', 'settling', 'returned', 'kept', 'part_kept', 'waived', 'lapsed')),
	CONSTRAINT "deposit_how" CHECK (how in ('hold', 'charge', 'hand')),
	CONSTRAINT "deposit_held" CHECK (state not in ('held', 'settling') or (how is not null and held_at is not null)),
	CONSTRAINT "deposit_settled" CHECK (kept_minor between 0 and amount_minor and damage_minor >= kept_minor and (damage_minor = 0 or state in ('settling', 'kept', 'part_kept', 'lapsed'))),
	CONSTRAINT "deposit_days" CHECK (opens_days_before between 0 and 365 and return_days_after between 0 and 60)
);
--> statement-breakpoint
ALTER TABLE "payment_attempt" DROP CONSTRAINT "payment_attempt_for_one";--> statement-breakpoint
ALTER TABLE "payment_attempt" ADD COLUMN "deposit_id" uuid;--> statement-breakpoint
ALTER TABLE "deposit" ADD CONSTRAINT "deposit_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deposit" ADD CONSTRAINT "deposit_booking_id_booking_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."booking"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deposit" ADD CONSTRAINT "deposit_payment_id_payment_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payment"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "deposit_asked_idx" ON "deposit" USING btree ("booking_id") WHERE state = 'asked';--> statement-breakpoint
CREATE INDEX "deposit_open_idx" ON "deposit" USING btree ("state") WHERE state in ('asked', 'held', 'settling');--> statement-breakpoint
CREATE INDEX "deposit_booking_idx" ON "deposit" USING btree ("booking_id");--> statement-breakpoint
CREATE INDEX "deposit_payment_idx" ON "deposit" USING btree ("payment_id");--> statement-breakpoint
CREATE INDEX "deposit_org_idx" ON "deposit" USING btree ("org_id");--> statement-breakpoint
ALTER TABLE "payment_attempt" ADD CONSTRAINT "payment_attempt_deposit_id_deposit_id_fk" FOREIGN KEY ("deposit_id") REFERENCES "public"."deposit"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payment_attempt_open_deposit_idx" ON "payment_attempt" USING btree ("deposit_id") WHERE state = 'open' and deposit_id is not null;--> statement-breakpoint
CREATE INDEX "payment_attempt_deposit_idx" ON "payment_attempt" USING btree ("deposit_id","created_at") WHERE deposit_id is not null;--> statement-breakpoint
ALTER TABLE "payment_attempt" ADD CONSTRAINT "payment_attempt_for_one" CHECK (num_nonnulls(hold_id, schedule_id, deposit_id) = 1);--> statement-breakpoint
-- The owner of the tables is held to row level security as well, hence NO FORCE while the deposits of every
-- organization are carried over.
ALTER TABLE "payment" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "folio" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "booking" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
INSERT INTO "deposit" ("id", "org_id", "booking_id", "amount_minor", "currency", "opens_days_before", "return_days_after", "state", "how", "method", "provider_ref", "held_at", "reason", "settled_at", "created_by", "created_at")
	SELECT p.id, p.org_id, f.booking_id, p.amount_minor::integer, f.currency, 0, 1,
		CASE p.state WHEN 'held' THEN 'held' ELSE 'returned' END,
		CASE WHEN p.provider_ref IS NULL THEN 'hand' ELSE 'hold' END,
		CASE WHEN p.provider_ref IS NULL THEN p.method END,
		p.provider_ref, p.received_at,
		CASE p.state WHEN 'released' THEN p.reason END,
		CASE p.state WHEN 'released' THEN p.received_at END,
		CASE WHEN p.created_by ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN p.created_by::uuid END,
		p.received_at
	FROM "payment" p JOIN "folio" f ON f.id = p.folio_id JOIN "booking" b ON b.id = f.booking_id
	WHERE p.state IN ('held', 'released') AND p.amount_minor > 0;--> statement-breakpoint
DELETE FROM "payment" p USING "deposit" d WHERE d.id = p.id AND p.state IN ('held', 'released');--> statement-breakpoint
ALTER TABLE "booking" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "folio" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "payment" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "deposit" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "deposit" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "deposit" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "deposit" TO pms_app;
