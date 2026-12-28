ALTER TABLE "property" ADD COLUMN "moved_here_at" timestamp with time zone;
--> statement-breakpoint
-- One Channex property has one listing here, whichever organization it is in (PROV-3). Until now two
-- listings of the same name could be linked to one. A database where that has happened keeps
-- working, without the guarantee: the warning says how many there are, and this finds them:
--   select channex_property_id, array_agg(title) from property
--   where channex_property_id is not null and archived_at is null group by 1 having count(*) > 1;
DO $$
BEGIN
  CREATE UNIQUE INDEX "property_channex_idx" ON "property" USING btree ("channex_property_id") WHERE channex_property_id is not null and archived_at is null;
EXCEPTION WHEN unique_violation THEN
  RAISE WARNING 'property_channex_idx is not unique: % Channex properties are linked to more than one listing', (
    SELECT count(*) FROM (
      SELECT 1 FROM "property" WHERE channex_property_id is not null and archived_at is null
      GROUP BY channex_property_id HAVING count(*) > 1
    ) twice
  );
  CREATE INDEX "property_channex_idx" ON "property" USING btree ("channex_property_id") WHERE channex_property_id is not null and archived_at is null;
END
$$;
