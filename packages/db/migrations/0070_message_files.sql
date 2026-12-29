-- A file a guest sends belongs to a message (spec 09 MSG-30). Those that came in before have none: the
-- next poll reads the conversations of their property from the start, once, and files them.
CREATE INDEX "attachment_message_idx" ON "attachment" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX "attachment_loose_idx" ON "attachment" USING btree ("thread_id") WHERE message_id is null and scan_state = 'pending';
