-- spec 05 BK-12: what a guest asks for when booking, when they come and where they live. The words and
-- the address are sealed. What stood in the clear on the arrival form stays until the night job
-- (`retention.purge`) has sealed it.
ALTER TABLE "booking" ADD COLUMN "arrival_hour" text;--> statement-breakpoint
ALTER TABLE "booking" ADD COLUMN "wishes_enc" text;--> statement-breakpoint
ALTER TABLE "booking" ADD COLUMN "address_enc" text;--> statement-breakpoint
ALTER TABLE "pre_checkin" ADD COLUMN "preferences_enc" text;--> statement-breakpoint
ALTER TABLE "booking" ADD CONSTRAINT "booking_arrival_hour" CHECK ("arrival_hour" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');--> statement-breakpoint
-- spec 08 OPS-19: a note the cleaners read as well
ALTER TABLE "note" ADD CONSTRAINT "note_visibility" CHECK ("visibility" IN ('staff', 'cleaners'));
