DROP INDEX "message_template_name_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "message_template_name_idx" ON "message_template" USING btree ("org_id","name","locale") WHERE archived_at is null;