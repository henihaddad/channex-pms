-- spec 08 §8.10: the nights of a guest who never came say so themselves. No-shows from before this
-- have no "no_show_at": the night job (`availability.recount`) brings them up to date.
ALTER TABLE "stay_state" ADD COLUMN "no_show_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "stay_state" ADD COLUMN "expected_again_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "stay_state_booking_idx" ON "stay_state" USING btree ("booking_id");--> statement-breakpoint
ALTER TABLE "booking_room_day" ADD CONSTRAINT "booking_room_day_status" CHECK ("status" IN ('confirmed', 'cancelled', 'no_show'));--> statement-breakpoint
ALTER TABLE "stay_state" ADD CONSTRAINT "stay_state_state" CHECK ("state" IN ('expected', 'checked_in', 'checked_out', 'no_show'));
