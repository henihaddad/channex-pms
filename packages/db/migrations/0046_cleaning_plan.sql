DROP INDEX "turnover_task_key_idx";--> statement-breakpoint
ALTER TABLE "checklist" ADD COLUMN "property_id" uuid;--> statement-breakpoint
ALTER TABLE "turnover_task" ADD COLUMN "added_by" uuid;--> statement-breakpoint
ALTER TABLE "turnover_task" ADD COLUMN "skipped_by" uuid;--> statement-breakpoint
ALTER TABLE "checklist" ADD CONSTRAINT "checklist_property_id_property_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."property"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- With several lists for one kind of clean only the oldest was ever used: the others are put away.
ALTER TABLE "checklist" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
UPDATE "checklist" c SET archived_at = now() WHERE c.archived_at IS NULL AND EXISTS (
  SELECT 1 FROM "checklist" o WHERE o.org_id = c.org_id AND o.task_type = c.task_type AND o.archived_at IS NULL
    AND (o.created_at, o.id) < (c.created_at, c.id));--> statement-breakpoint
ALTER TABLE "checklist" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE UNIQUE INDEX "checklist_kind_idx" ON "checklist" USING btree ("org_id","task_type") WHERE archived_at is null and property_id is null;--> statement-breakpoint
CREATE UNIQUE INDEX "checklist_place_kind_idx" ON "checklist" USING btree ("property_id","task_type") WHERE archived_at is null and property_id is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "turnover_task_key_idx" ON "turnover_task" USING btree ("unit_id","date","type") WHERE state <> 'cancelled';