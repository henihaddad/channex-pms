-- Tries to pay (spec 10 §10.4d): each is written down before the card processor is asked, so what became of it can
-- be looked up whatever happened to the answer. They take the place of the single intent that a checkout and an
-- amount could remember, and of the key the confirm button sent along.
CREATE TABLE "payment_attempt" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"hold_id" uuid,
	"schedule_id" uuid,
	"booking_id" uuid,
	"amount_minor" integer NOT NULL,
	"currency" text NOT NULL,
	"provider" text NOT NULL,
	"intent_ref" text,
	"state" text DEFAULT 'open' NOT NULL,
	"failure" text,
	"source" text NOT NULL,
	"keep_card" boolean DEFAULT false NOT NULL,
	"payment_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"settled_at" timestamp with time zone,
	CONSTRAINT "payment_attempt_for_one" CHECK (num_nonnulls(hold_id, schedule_id) = 1),
	CONSTRAINT "payment_attempt_amount" CHECK (amount_minor >= 0)
);
--> statement-breakpoint
ALTER TABLE "payment_attempt" ADD CONSTRAINT "payment_attempt_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_attempt" ADD CONSTRAINT "payment_attempt_hold_id_booking_hold_id_fk" FOREIGN KEY ("hold_id") REFERENCES "public"."booking_hold"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_attempt" ADD CONSTRAINT "payment_attempt_schedule_id_payment_schedule_id_fk" FOREIGN KEY ("schedule_id") REFERENCES "public"."payment_schedule"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_attempt" ADD CONSTRAINT "payment_attempt_booking_id_booking_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."booking"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_attempt" ADD CONSTRAINT "payment_attempt_payment_id_payment_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payment"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payment_attempt_open_hold_idx" ON "payment_attempt" USING btree ("hold_id") WHERE state = 'open' and hold_id is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "payment_attempt_open_schedule_idx" ON "payment_attempt" USING btree ("schedule_id") WHERE state = 'open' and schedule_id is not null;--> statement-breakpoint
CREATE INDEX "payment_attempt_unsettled_idx" ON "payment_attempt" USING btree ("created_at") WHERE state in ('open', 'left', 'returning');--> statement-breakpoint
CREATE INDEX "payment_attempt_hold_idx" ON "payment_attempt" USING btree ("hold_id","created_at") WHERE hold_id is not null;--> statement-breakpoint
CREATE INDEX "payment_attempt_schedule_idx" ON "payment_attempt" USING btree ("schedule_id","created_at") WHERE schedule_id is not null;--> statement-breakpoint
CREATE INDEX "payment_attempt_booking_idx" ON "payment_attempt" USING btree ("booking_id");--> statement-breakpoint
CREATE INDEX "payment_attempt_payment_idx" ON "payment_attempt" USING btree ("payment_id");--> statement-breakpoint
CREATE INDEX "payment_attempt_org_idx" ON "payment_attempt" USING btree ("org_id","created_at");--> statement-breakpoint
-- The owner of the tables is held to row level security as well, hence NO FORCE while the payments that guests of
-- every organization have begun are carried over.
ALTER TABLE "booking_hold" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "payment_schedule" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "booking" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
INSERT INTO "payment_attempt" ("id", "org_id", "hold_id", "amount_minor", "currency", "provider", "intent_ref", "source", "keep_card", "created_at")
	SELECT gen_random_uuid(), org_id, id, coalesce((quote->>'dueNowMinor')::numeric::integer, 0), coalesce(quote->>'currency', 'EUR'),
		CASE WHEN payment_intent_id LIKE 'pi\_fake%' THEN 'fake' WHEN payment_intent_id ~ '^(pi|seti)_' THEN 'stripe' ELSE 'whop' END,
		payment_intent_id, 'guest', coalesce((quote->>'keepCard')::boolean, false), updated_at
	FROM "booking_hold" WHERE state = 'held' AND payment_intent_id IS NOT NULL;--> statement-breakpoint
INSERT INTO "payment_attempt" ("id", "org_id", "schedule_id", "booking_id", "amount_minor", "currency", "provider", "intent_ref", "source", "created_at")
	SELECT gen_random_uuid(), ps.org_id, ps.id, ps.booking_id, coalesce(ps.intent_minor, ps.amount_minor), ps.currency,
		CASE WHEN ps.intent_id LIKE 'pi\_fake%' THEN 'fake' WHEN ps.intent_id ~ '^(pi|seti)_' THEN 'stripe' ELSE 'whop' END,
		ps.intent_id, 'guest', coalesce(ps.intent_at, now())
	FROM "payment_schedule" ps JOIN "booking" b ON b.id = ps.booking_id WHERE ps.intent_id IS NOT NULL AND ps.state <> 'paid';--> statement-breakpoint
ALTER TABLE "booking" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "payment_schedule" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "booking_hold" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP INDEX "booking_hold_idempotency_idx";--> statement-breakpoint
ALTER TABLE "booking_hold" DROP COLUMN "idempotency_key";--> statement-breakpoint
ALTER TABLE "booking_hold" DROP COLUMN "payment_intent_id";--> statement-breakpoint
ALTER TABLE "payment_schedule" DROP COLUMN "intent_id";--> statement-breakpoint
ALTER TABLE "payment_schedule" DROP COLUMN "intent_minor";--> statement-breakpoint
ALTER TABLE "payment_schedule" DROP COLUMN "intent_at";--> statement-breakpoint
ALTER TABLE "payment_attempt" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "payment_attempt" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "payment_attempt" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "payment_attempt" TO pms_app;
