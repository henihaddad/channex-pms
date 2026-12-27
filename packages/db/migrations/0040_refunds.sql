ALTER TABLE "payment" ADD COLUMN "refund_of" uuid;--> statement-breakpoint
-- Two ways of writing a refund become one. The team's turned the payment itself into "refunded",
-- a guest's own cancellation added a row below zero and left the payment as it was, and every sum
-- was right for one of them only. From here on a refund is always a row of its own below zero.
-- The owner of the tables is held to row level security as well (0001), hence NO FORCE while the
-- rows of every organization are put right.
ALTER TABLE "payment" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
UPDATE "payment" r SET "refund_of" = (
  SELECT p."id" FROM "payment" p
  WHERE p."folio_id" = r."folio_id" AND p."state" = 'captured' AND p."provider_ref" IS NOT NULL
    AND p."amount_minor" >= -r."amount_minor"
  ORDER BY p."received_at" LIMIT 1
) WHERE r."state" = 'refunded' AND r."amount_minor" < 0;--> statement-breakpoint
INSERT INTO "payment" ("id", "org_id", "folio_id", "method", "amount_minor", "state", "reason", "received_at", "created_by", "refund_of")
SELECT gen_random_uuid(), "org_id", "folio_id", "method", -"amount_minor", 'refunded', "reason", "received_at", "created_by", "id"
FROM "payment" WHERE "state" = 'refunded' AND "amount_minor" > 0;--> statement-breakpoint
UPDATE "payment" SET "state" = 'captured', "reason" = NULL WHERE "state" = 'refunded' AND "amount_minor" > 0;--> statement-breakpoint
ALTER TABLE "payment" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- Airbnb takes every payment itself, and Channex leaves "payment_collect" empty on its bookings:
-- each of them was shown as money that the guest still owes the host.
ALTER TABLE "booking" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
UPDATE "booking" SET "payment_collect" = 'ota' WHERE "payment_collect" IS NULL AND "ota_name" ILIKE '%airbnb%';--> statement-breakpoint
ALTER TABLE "booking" FORCE ROW LEVEL SECURITY;
