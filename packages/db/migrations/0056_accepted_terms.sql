ALTER TABLE "booking_terms" ADD COLUMN "cancellation" jsonb;--> statement-breakpoint
-- Whoever has booked keeps the terms their place has today, when somebody changes them tomorrow.
ALTER TABLE "booking_terms" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "booking" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "booking_room" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "policy" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
UPDATE "booking_terms" bt SET cancellation = coalesce(
  (SELECT p.cancellation FROM "policy" p WHERE p.property_id = coalesce(
    (SELECT (br.placement ->> 'channelPropertyId')::uuid FROM "booking_room" br
      WHERE br.booking_id = b.id AND br.placement IS NOT NULL ORDER BY br.id LIMIT 1), b.property_id)
    ORDER BY p.id LIMIT 1),
  '{"type": "flexible"}'::jsonb)
FROM "booking" b WHERE b.id = bt.booking_id AND b.ota_name IN ('direct', 'staff', 'phone', 'walk_in');--> statement-breakpoint
ALTER TABLE "policy" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "booking_room" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "booking" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "booking_terms" FORCE ROW LEVEL SECURITY;
