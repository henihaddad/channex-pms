ALTER TABLE "channel_connection" ADD COLUMN "earlier_state" text;--> statement-breakpoint
ALTER TABLE "channel_connection" ADD COLUMN "earlier_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "channel_connection" ADD COLUMN "earlier_error" text;--> statement-breakpoint
ALTER TABLE "channel_connection" ADD CONSTRAINT "channel_connection_earlier_check" CHECK ("earlier_state" in ('waiting','asked','refused','by_hand'));
