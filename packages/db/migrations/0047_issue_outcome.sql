-- OPS-10: a repair ends with what was done, in the words of whoever did it; and a contractor's page
-- reads the repairs given to one person.
ALTER TABLE "maintenance_issue" ADD COLUMN "outcome" text;--> statement-breakpoint
CREATE INDEX "maintenance_issue_assignee_idx" ON "maintenance_issue" USING btree ("assignee_id","state");
