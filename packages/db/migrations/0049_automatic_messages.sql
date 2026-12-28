-- An automatic message owns its words now (spec 09 §9.5): the texts of the template it used, in every
-- language that template was written in, move into the rule.
ALTER TABLE "automation_rule" ADD COLUMN "texts" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "automation_rule" ADD COLUMN "main_locale" text DEFAULT 'en' NOT NULL;--> statement-breakpoint
ALTER TABLE "automation_rule" ADD COLUMN "since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "automation_rule" ADD COLUMN "made_from" text;--> statement-breakpoint
ALTER TABLE "automation_rule" ADD COLUMN "archived_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "automation_rule" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "automation_run" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "message_template" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "booking" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
UPDATE "automation_rule" r
SET ("main_locale", "texts") = (
  SELECT t."locale", (
    SELECT jsonb_object_agg(v."locale", v."body") FROM (
      SELECT DISTINCT ON (x."locale") x."locale", x."body" FROM "message_template" x
      WHERE x."org_id" = r."org_id" AND x."name" = t."name" AND (x."archived_at" IS NULL OR x."id" = t."id")
      ORDER BY x."locale", (x."id" = t."id") DESC, x."updated_at" DESC
    ) v
  )
  FROM "message_template" t WHERE t."id" = r."template_id"
)
WHERE EXISTS (SELECT 1 FROM "message_template" t WHERE t."id" = r."template_id");--> statement-breakpoint
-- Days are counted forwards from now on, and what was typed where it had no meaning is gone. The
-- hours that used to be assumed are written down, so that nothing moves.
UPDATE "automation_rule" SET
  "offset_days" = CASE "trigger"
    WHEN 'before_arrival' THEN least(abs(coalesce("offset_days", 1)), 90)
    WHEN 'after_departure' THEN least(abs(coalesce("offset_days", 1)), 30)
    WHEN 'checkout_day' THEN 0 END,
  "at_local_time" = CASE "trigger"
    WHEN 'before_arrival' THEN coalesce("at_local_time", '10:00')
    WHEN 'after_departure' THEN coalesce("at_local_time", '10:00')
    WHEN 'mid_stay' THEN coalesce("at_local_time", '10:00')
    WHEN 'checkout_day' THEN coalesce("at_local_time", '08:00') END,
  -- a longer look back than before must not send what the old one had given up on
  "since" = CASE WHEN "enabled" THEN now() - interval '24 hours' END
WHERE "since" IS NULL;--> statement-breakpoint
UPDATE "automation_rule" SET "conditions" = jsonb_set("conditions", '{providers}',
  (SELECT jsonb_agg(lower(p)) FROM jsonb_array_elements_text("conditions" -> 'providers') p))
WHERE jsonb_typeof("conditions" -> 'providers') = 'array' AND jsonb_array_length("conditions" -> 'providers') > 0;--> statement-breakpoint
-- A stay that moves gets the message for its new dates, so the dates are part of the key.
UPDATE "automation_run" u
SET "dedupe_key" = (
  SELECT u."dedupe_key" || ':' || (CASE r."trigger" WHEN 'before_arrival' THEN b."arrival_date" ELSE b."departure_date" END)::text
  FROM "automation_rule" r, "booking" b WHERE r."id" = u."rule_id" AND b."id" = u."booking_id"
)
WHERE EXISTS (
  SELECT 1 FROM "automation_rule" r, "booking" b
  WHERE r."id" = u."rule_id" AND b."id" = u."booking_id" AND r."trigger" IN ('before_arrival', 'checkout_day')
    AND u."dedupe_key" = u."rule_id" || ':' || u."booking_id" || ':' || r."trigger"
);--> statement-breakpoint
-- Reasons become codes, which every language can put into words.
UPDATE "automation_run" SET "reason" = CASE
    WHEN "reason" LIKE 'missing variables: %' THEN 'late:missing:' || replace(substr("reason", 20), ', ', ',')
    WHEN "reason" LIKE 'property kill switch%' THEN 'late:stopped'
    WHEN "reason" LIKE 'guest replied%' THEN 'late:question'
    WHEN "reason" LIKE 'daily limit%' THEN 'late:one_a_day'
    WHEN "reason" LIKE 'stay limit%' THEN 'enough'
    WHEN "reason" LIKE 'no access credential%' THEN 'late:no_code'
    WHEN "reason" = 'nothing left to pay' THEN 'nothing_to_pay'
    WHEN "reason" = 'rule disabled' THEN 'switched_off'
    ELSE 'gone' END
WHERE "reason" IS NOT NULL;--> statement-breakpoint
UPDATE "automation_run" SET "state" = 'skipped' WHERE "state" NOT IN ('sent', 'skipped');--> statement-breakpoint
ALTER TABLE "automation_rule" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "automation_run" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "message_template" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "booking" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "automation_rule" DROP CONSTRAINT "automation_rule_template_id_message_template_id_fk";--> statement-breakpoint
ALTER TABLE "automation_rule" DROP COLUMN "template_id";--> statement-breakpoint
ALTER TABLE "automation_rule" ADD CONSTRAINT "automation_rule_days_check" CHECK ("offset_days" BETWEEN 0 AND 90);--> statement-breakpoint
ALTER TABLE "automation_rule" ADD CONSTRAINT "automation_rule_texts_check" CHECK (jsonb_typeof("texts") = 'object');--> statement-breakpoint
ALTER TABLE "automation_run" ADD CONSTRAINT "automation_run_state_check" CHECK ("state" IN ('sent', 'held', 'skipped'));--> statement-breakpoint
CREATE INDEX "automation_run_recent_idx" ON "automation_run" USING btree ("org_id","executed_at");--> statement-breakpoint
CREATE INDEX "automation_run_held_idx" ON "automation_run" USING btree ("org_id") WHERE "automation_run"."state" = 'held';--> statement-breakpoint
-- The name of a saved reply that was put away can be used again.
DROP INDEX "message_template_name_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "message_template_name_idx" ON "message_template" USING btree ("org_id","name","locale") WHERE "message_template"."archived_at" is null;--> statement-breakpoint
-- Worked out from the words whenever they are shown.
ALTER TABLE "message_template" DROP COLUMN "warnings";
