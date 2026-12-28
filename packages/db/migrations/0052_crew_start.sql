-- The form for a new crew came filled in with the middle of Lisbon, whatever the city, and
-- nobody could see that as a choice. Those crews start wherever their first clean is.
ALTER TABLE "crew" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
UPDATE "crew" SET "lat" = NULL, "lng" = NULL WHERE "lat" = '38.72' AND "lng" = '-9.14';--> statement-breakpoint
ALTER TABLE "crew" FORCE ROW LEVEL SECURITY;
