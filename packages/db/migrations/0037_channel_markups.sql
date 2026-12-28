ALTER TABLE "channel_connection" ADD COLUMN "sent_markup_bps" integer;--> statement-breakpoint
ALTER TABLE "channel_connection" ADD COLUMN "markup_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "channel_connection" ADD COLUMN "markup_problem" jsonb;