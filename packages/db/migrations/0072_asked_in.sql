-- Guests of Booking.com and Expedia are asked for money in their conversation (spec 10 §10.4d): the
-- message that asked last, so that one that never got through does not count as asked.
ALTER TABLE "deposit" ADD COLUMN "asked_in" uuid;--> statement-breakpoint
ALTER TABLE "payment_schedule" ADD COLUMN "asked_in" uuid;
