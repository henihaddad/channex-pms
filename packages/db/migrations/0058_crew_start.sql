-- The form for a new crew used to come filled in with the middle of Lisbon, whatever the city. A crew that
-- starts there is too far from every place elsewhere to be offered a clean (spec 08 OPS-9), and no page shows
-- where a crew starts any more. It starts nowhere in particular now; its towns say where it works.
ALTER TABLE "crew" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
UPDATE "crew" SET "lat" = NULL, "lng" = NULL WHERE "lat" = '38.72' AND "lng" = '-9.14';--> statement-breakpoint
ALTER TABLE "crew" FORCE ROW LEVEL SECURITY;
