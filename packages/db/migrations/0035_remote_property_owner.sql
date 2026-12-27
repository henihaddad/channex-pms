CREATE INDEX "property_channex_property_idx" ON "property" USING btree ("channex_property_id");--> statement-breakpoint
-- One provider account can hold the properties of many organizations. Before a provider property is
-- linked, somebody has to say whether it already belongs to another one, across tenants: yes or no,
-- nothing else. SECURITY DEFINER so pms_app can ask without bypassing RLS anywhere (spec 05 PROV-3).
CREATE OR REPLACE FUNCTION remote_property_linked(p_remote text, p_except uuid)
RETURNS boolean
LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM property p WHERE p.channex_property_id = p_remote AND p.id IS DISTINCT FROM p_except)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION remote_property_linked(text, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION remote_property_linked(text, uuid) TO pms_app;
