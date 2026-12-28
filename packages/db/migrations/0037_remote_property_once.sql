-- Asking whether a provider property is taken (0035) is not enough: two organizations can ask in the
-- same moment and both hear "no". So the link itself is checked when it is written, one writer at a
-- time per provider property (spec 05 PROV-3). A trigger and not a unique index, because an old
-- database may already hold such a pair, and it has to keep running until somebody separates them.
CREATE OR REPLACE FUNCTION property_remote_once()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.channex_property_id IS NOT DISTINCT FROM OLD.channex_property_id THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('property.channex:' || NEW.channex_property_id, 0));
  IF EXISTS (SELECT 1 FROM property p WHERE p.channex_property_id = NEW.channex_property_id AND p.id <> NEW.id) THEN
    RAISE EXCEPTION 'this provider property already belongs to another property'
      USING ERRCODE = 'unique_violation', CONSTRAINT = 'property_remote_once';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER property_remote_once
  BEFORE INSERT OR UPDATE OF channex_property_id ON property
  FOR EACH ROW WHEN (NEW.channex_property_id IS NOT NULL)
  EXECUTE FUNCTION property_remote_once();
