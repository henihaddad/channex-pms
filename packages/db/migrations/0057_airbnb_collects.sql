-- Airbnb takes every payment itself, and Channex leaves "payment_collect" empty on its bookings: each of them
-- was shown as money that the guest still owes the host. What the payment rules had planned for them goes too.
-- The owner of the tables is held to row level security as well, hence NO FORCE while every organization's
-- rows are put right.
ALTER TABLE "booking" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "payment_schedule" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
UPDATE "booking" SET "payment_collect" = 'ota' WHERE "payment_collect" IS NULL AND "ota_name" ILIKE '%airbnb%';--> statement-breakpoint
UPDATE "payment_schedule" s SET "state" = 'cancelled', "settled_at" = now()
FROM "booking" b
WHERE b."id" = s."booking_id" AND b."ota_name" ILIKE '%airbnb%' AND b."payment_collect" = 'ota'
  AND s."kind" = 'rule' AND s."state" = 'scheduled';--> statement-breakpoint
ALTER TABLE "payment_schedule" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "booking" FORCE ROW LEVEL SECURITY;
