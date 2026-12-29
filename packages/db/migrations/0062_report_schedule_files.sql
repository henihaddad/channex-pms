ALTER TABLE "report_schedule" ADD COLUMN "language" text DEFAULT 'en' NOT NULL;--> statement-breakpoint
-- spec 11 §11.3: a report goes out as an Excel file too
ALTER TABLE "report_schedule" DROP CONSTRAINT IF EXISTS report_schedule_cadence;--> statement-breakpoint
ALTER TABLE "report_schedule" ADD CONSTRAINT report_schedule_cadence CHECK (cadence IN ('daily', 'weekly', 'monthly') AND format IN ('csv', 'xlsx', 'pdf'));--> statement-breakpoint
-- What goes out already goes on in the language it had, the organization's. A name nobody chose was the
-- English one of its report; without it the report is called what it is called in the reader's language.
-- The owner of the tables is held to row level security as well, hence NO FORCE while every organization's
-- schedules change.
ALTER TABLE "organization" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "report_schedule" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
UPDATE "report_schedule" s SET "language" = o."locale" FROM "organization" o WHERE o."id" = s."org_id" AND o."locale" IN ('en', 'fr', 'ar');--> statement-breakpoint
UPDATE "report_schedule" SET "name" = '' WHERE ("report_key", "name") IN (
  ('production_by_day', 'Production by day'), ('kpi_summary', 'KPI summary'),
  ('pace_pickup', 'Pace and pickup'), ('booking_window', 'Booking window'),
  ('channel_performance', 'Channel performance'), ('arrivals', 'Arrivals manifest'),
  ('departures', 'Departures manifest'), ('in_house', 'In-house manifest'),
  ('sync_health_history', 'Sync health history'), ('unmapped_history', 'Unmapped booking history'),
  ('daily_revenue', 'Daily revenue'), ('commission_reconciliation', 'Commission reconciliation'),
  ('invoice_register', 'Invoice register'), ('owner_statement_register', 'Owner statement register'),
  ('guest_repeat', 'Guest history and repeat rate'), ('review_scores', 'Review scores'),
  ('message_response', 'Message response performance'));--> statement-breakpoint
ALTER TABLE "report_schedule" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "organization" FORCE ROW LEVEL SECURITY;
