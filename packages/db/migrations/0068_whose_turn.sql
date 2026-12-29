-- Whose turn it is with money (spec 10 §10.4d): the job that charges and writes, and the pages that say what it will
-- do next, count from the day a card was last tried, the day the guest was last asked, and what they were told their
-- card would be charged with. The first two shared one column.
-- "failed" was the end of an amount after one refusal: what a guest still owes is open until it is paid or no
-- longer owed. One that has been replaced or paid since, or whose stay is cancelled, is not asked for again.
DROP INDEX "payment_schedule_refused_idx";--> statement-breakpoint
ALTER TABLE "payment_schedule" ADD COLUMN "tried_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payment_schedule" ADD COLUMN "told_for" date;--> statement-breakpoint
ALTER TABLE "payment_schedule" ADD COLUMN "told_minor" integer;--> statement-breakpoint
ALTER TABLE "booking" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "payment_schedule" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
UPDATE "payment_schedule" SET "tried_at" = "asked_at", "asked_at" = CASE WHEN "asks" > 0 THEN "asked_at" END WHERE "attempts" > 0;--> statement-breakpoint
UPDATE "payment_schedule" p SET "state" = 'cancelled', "settled_at" = now()
WHERE p."state" = 'failed' AND (
  EXISTS (SELECT 1 FROM "booking" b WHERE b."id" = p."booking_id" AND b."status" = 'cancelled')
  OR EXISTS (SELECT 1 FROM "payment_schedule" o WHERE o."booking_id" = p."booking_id" AND o."id" <> p."id"
    AND o."rule_id" IS NOT DISTINCT FROM p."rule_id" AND (o."state" IN ('scheduled', 'paid') OR (o."state" = 'failed' AND o."id" > p."id"))));--> statement-breakpoint
UPDATE "payment_schedule" SET "state" = 'scheduled' WHERE "state" = 'failed';--> statement-breakpoint
ALTER TABLE "payment_schedule" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "booking" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "payment_schedule" DROP CONSTRAINT "payment_schedule_state";--> statement-breakpoint
ALTER TABLE "payment_schedule" ADD CONSTRAINT "payment_schedule_state" CHECK (state IN ('scheduled', 'paid', 'cancelled') AND amount_minor >= 0);--> statement-breakpoint
ALTER TABLE "payment_schedule" ADD CONSTRAINT "payment_schedule_told" CHECK ((told_for IS NULL) = (told_minor IS NULL));--> statement-breakpoint
CREATE INDEX "payment_schedule_refused_idx" ON "payment_schedule" USING btree ("org_id","tried_at") WHERE attempts > 0;
