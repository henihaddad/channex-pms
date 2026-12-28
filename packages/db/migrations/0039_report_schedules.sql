ALTER TABLE "report_schedule" ADD COLUMN "language" text DEFAULT 'en' NOT NULL;--> statement-breakpoint
-- spec 11 §11.3: a report goes out as an Excel file too
ALTER TABLE "report_schedule" DROP CONSTRAINT IF EXISTS report_schedule_cadence;--> statement-breakpoint
ALTER TABLE "report_schedule" ADD CONSTRAINT report_schedule_cadence CHECK (cadence IN ('daily', 'weekly', 'monthly') AND format IN ('csv', 'xlsx', 'pdf'));
