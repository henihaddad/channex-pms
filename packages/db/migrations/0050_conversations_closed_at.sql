ALTER TABLE "message_thread" ADD COLUMN "closed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "message_thread" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "message" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- what was closed before today stays dealt with: it is not dug up again with the next question
UPDATE "message_thread" SET "closed_at" = "updated_at" WHERE "state" <> 'open';--> statement-breakpoint
-- a message that a rule sent at its hour took the guest's question off the list of the team, though
-- nobody had answered it: the questions of the last two days come back
UPDATE "message_thread" t SET "first_response_at" = NULL, "last_outbound_at" = (
  SELECT max(o."sent_at") FROM "message" o
  WHERE o."thread_id" = t."id" AND o."kind" = 'guest_message' AND o."direction" = 'outbound'
    AND NOT o."is_holding" AND o."automation_rule_id" IS NULL AND o."delivery_state" IS DISTINCT FROM 'failed'
)
WHERE t."state" = 'open' AND t."last_inbound_at" > now() - interval '2 days' AND t."last_outbound_at" >= t."last_inbound_at"
  AND NOT EXISTS (
    SELECT 1 FROM "message" o
    WHERE o."thread_id" = t."id" AND o."kind" = 'guest_message' AND o."direction" = 'outbound'
      AND NOT o."is_holding" AND o."automation_rule_id" IS NULL AND o."delivery_state" IS DISTINCT FROM 'failed'
      AND o."sent_at" >= t."last_inbound_at"
  );--> statement-breakpoint
ALTER TABLE "message" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "message_thread" FORCE ROW LEVEL SECURITY;
