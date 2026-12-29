-- Payment plans (spec 10 §10.4c): how guests pay, for each listing and channel, in place of single payment rules.
-- Exactly one plan covers a booking. The rules that applied together are written down as one plan, so nobody
-- has to set anything up again, and a property whose guests paid when they booked by its own guarantee keeps that
-- first payment.
CREATE TABLE "payment_plan" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"parts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"keep_card" boolean DEFAULT true NOT NULL,
	"deposit" jsonb,
	"currency" text,
	"property_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"channels" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_plan_shape" CHECK (
		jsonb_typeof(parts) = 'array' AND jsonb_typeof(property_ids) = 'array' AND jsonb_typeof(channels) = 'array'
	)
);
--> statement-breakpoint
ALTER TABLE "payment_plan" ADD CONSTRAINT "payment_plan_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payment_plan_org_idx" ON "payment_plan" USING btree ("org_id","position");--> statement-breakpoint
-- The owner of the tables is held to row level security as well, hence NO FORCE while every organization's rules
-- are read.
ALTER TABLE "payment_rule" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "payment_schedule" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "booking_engine_settings" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "property" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "booking_terms" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "booking" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "booking_room" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- A channel as `channelKey` names it; only for this migration.
CREATE FUNCTION channel_key_of(raw text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
	SELECT CASE
		WHEN c IN ('', 'direct', 'staff', 'manual', 'website', 'phone', 'walkin', 'offline', 'be') THEN 'direct'
		WHEN c LIKE '%booking%' THEN 'booking_com'
		WHEN c LIKE '%airbnb%' THEN 'airbnb'
		WHEN c LIKE '%vrbo%' OR c LIKE '%homeaway%' THEN 'vrbo'
		WHEN c LIKE '%expedia%' OR c LIKE '%hotelscom%' THEN 'expedia'
		ELSE 'other' END
	FROM (SELECT regexp_replace(lower(coalesce(raw, '')), '[^a-z0-9]', '', 'g') AS c) x
$$;--> statement-breakpoint
WITH rule AS (
	SELECT r.id, r.org_id, r.name, r.position, r.enabled, r.trigger, r.amount_kind, r.amount_value,
		ARRAY(SELECT p::uuid FROM jsonb_array_elements_text(r.property_ids) p ORDER BY 1) AS places,
		ARRAY(SELECT DISTINCT channel_key_of(x) FROM jsonb_array_elements_text(r.channels) x ORDER BY 1) AS channels,
		jsonb_build_object('id', r.id, 'trigger', r.trigger, 'offsetDays', r.offset_days, 'amount',
			CASE r.amount_kind
				WHEN 'percent' THEN jsonb_build_object('kind', 'percent', 'percentBps', r.amount_value)
				WHEN 'fixed' THEN jsonb_build_object('kind', 'fixed', 'amountMinor', r.amount_value)
				ELSE '{"kind": "remainder"}'::jsonb END) AS part
	FROM "payment_rule" r
	-- one that takes nothing says nothing
	WHERE r.amount_kind = 'remainder' OR r.amount_value > 0
),
-- what a property's own guarantee takes when a guest books
guarantee AS (
	SELECT s.org_id, s.property_id, CASE s.guarantee ->> 'kind'
			WHEN 'prepay' THEN '{"kind": "remainder"}'::jsonb
			WHEN 'deposit_percent' THEN jsonb_build_object('kind', 'percent', 'percentBps', (s.guarantee ->> 'percentBps')::int)
			ELSE jsonb_build_object('kind', 'fixed', 'amountMinor', (s.guarantee ->> 'amountMinor')::int) END AS amount
	FROM "booking_engine_settings" s
	WHERE s.guarantee ->> 'kind' IN ('prepay', 'deposit_percent', 'deposit_fixed')
),
-- every listing whose guests may pay otherwise than the others', and null for all the others
place AS (
	SELECT DISTINCT org_id, NULL::uuid AS id FROM rule WHERE enabled
	UNION
	SELECT p.org_id, p.id FROM rule r JOIN "property" p ON p.org_id = r.org_id AND p.id = ANY (r.places) WHERE r.enabled
	UNION
	SELECT g.org_id, g.property_id FROM guarantee g
),
-- the rules that applied together there, up to the one that takes the rest
applied AS (
	SELECT * FROM (
		SELECT p.org_id, p.id AS place, c.channel, r.id, r.name, r.position, r.trigger, r.amount_kind, r.amount_value, r.part,
			count(*) FILTER (WHERE r.amount_kind = 'remainder') OVER (PARTITION BY p.org_id, p.id, c.channel
				ORDER BY r.position, r.id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS after_the_rest
		FROM place p
		CROSS JOIN unnest(ARRAY['booking_com', 'direct', 'expedia', 'other', 'vrbo']) AS c(channel)
		JOIN rule r ON r.org_id = p.org_id AND r.enabled
			AND (cardinality(r.places) = 0 OR p.id = ANY (r.places))
			AND (cardinality(r.channels) = 0 OR c.channel = ANY (r.channels))
	) x WHERE after_the_rest = 0
),
-- the guarantee stands in for what the rules ask on the day of booking, unless they ask for as much
paid AS (
	SELECT a.org_id, a.place, a.channel, CASE WHEN g.amount IS NULL
			OR (bool_and(a.trigger = 'confirmation') AND bool_or(a.amount_kind = 'remainder'))
			OR (g.amount ->> 'kind' = 'percent' AND (g.amount ->> 'percentBps')::int <= coalesce(
				sum(a.amount_value) FILTER (WHERE a.trigger = 'confirmation' AND a.amount_kind = 'percent'), 0))
		THEN NULL ELSE g.amount END AS first_payment
	FROM applied a LEFT JOIN guarantee g ON g.property_id = a.place AND a.channel = 'direct'
	GROUP BY a.org_id, a.place, a.channel, g.amount
),
agreed AS (
	SELECT p.org_id, p.place, p.channel, min(a.position) AS position,
		string_agg(a.name, ' · ' ORDER BY a.position, a.id) AS name,
		CASE WHEN p.first_payment IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(
			jsonb_build_object('trigger', 'confirmation', 'offsetDays', 0, 'amount', p.first_payment)) END
		|| coalesce(jsonb_agg(a.part ORDER BY a.position, a.id) FILTER (WHERE p.first_payment IS NULL
			OR (p.first_payment ->> 'kind' <> 'remainder'
				AND (a.trigger <> 'confirmation' OR a.amount_kind = 'remainder'))), '[]'::jsonb) AS parts
	FROM paid p JOIN applied a ON a.org_id = p.org_id AND a.channel = p.channel AND a.place IS NOT DISTINCT FROM p.place
	GROUP BY p.org_id, p.place, p.channel, p.first_payment
),
on_channels AS (
	SELECT a.org_id, a.place, a.parts, min(a.name) AS name, min(a.position) AS position,
		jsonb_agg(a.channel ORDER BY a.channel) AS channels
	FROM agreed a LEFT JOIN agreed others ON a.place IS NOT NULL AND others.place IS NULL
		AND others.org_id = a.org_id AND others.channel = a.channel
	WHERE others.parts IS DISTINCT FROM a.parts
	GROUP BY a.org_id, a.place, a.parts
),
plan AS (
	SELECT org_id, parts, min(name) AS name, min(position) AS position, true AS enabled,
		coalesce(jsonb_agg(place ORDER BY place) FILTER (WHERE place IS NOT NULL), '[]'::jsonb) AS property_ids,
		CASE WHEN jsonb_array_length(channels) = 5 THEN '[]'::jsonb ELSE channels END AS channels
	FROM on_channels GROUP BY org_id, parts, channels, place IS NULL
	UNION ALL
	-- those that were switched off, one plan for each reach
	SELECT org_id, jsonb_agg(part ORDER BY amount_kind = 'remainder', position, id),
		string_agg(name, ' · ' ORDER BY position, id), min(position), false,
		to_jsonb(places), to_jsonb(array_remove(channels, 'airbnb'))
	FROM rule WHERE NOT enabled AND channels <> ARRAY['airbnb'] GROUP BY org_id, places, channels
)
INSERT INTO "payment_plan" (id, org_id, name, parts, keep_card, currency, property_ids, channels, enabled, position)
SELECT gen_random_uuid(), p.org_id, left(p.name, 200),
	(SELECT jsonb_agg(jsonb_build_object('id', gen_random_uuid()) || part ORDER BY n)
		FROM jsonb_array_elements(p.parts) WITH ORDINALITY AS x(part, n)),
	-- a card was kept for what comes later, and for nothing else
	jsonb_path_exists(p.parts, '$[*] ? (@.trigger != "confirmation" && @.offsetDays > 0)'),
	-- nobody ever said which currency an amount was in: the one of the listings it is for, when they share one
	CASE WHEN jsonb_path_exists(p.parts, '$[*].amount ? (@.kind == "fixed")') THEN
		(SELECT CASE WHEN count(DISTINCT pr.currency) = 1 THEN min(pr.currency) END FROM "property" pr
			WHERE pr.org_id = p.org_id AND (p.property_ids = '[]'::jsonb OR p.property_ids ? pr.id::text)) END,
	p.property_ids, p.channels, p.enabled,
	row_number() OVER (PARTITION BY p.org_id ORDER BY p.enabled DESC, p.property_ids = '[]'::jsonb DESC, p.position, p.name) - 1
FROM plan p;--> statement-breakpoint
-- What falls on the day of arrival is paid at the door: nobody is charged or written to for it by itself.
UPDATE "payment_schedule" s SET state = 'cancelled', settled_at = now()
FROM "payment_rule" r WHERE r.id = s.rule_id AND s.kind = 'rule' AND s.state = 'scheduled'
	AND r.trigger <> 'confirmation' AND r.offset_days = 0;--> statement-breakpoint
-- A booking keeps the payments it was sold with: those of its own listing and channel, in their order.
UPDATE "booking_terms" t SET rules = (
	SELECT coalesce(jsonb_agg(jsonb_build_object('id', r -> 'id', 'name', r -> 'name', 'trigger', r -> 'trigger',
			'offsetDays', r -> 'offsetDays', 'amount', r -> 'amount') ORDER BY (r ->> 'position')::int, r ->> 'id'), '[]'::jsonb)
	FROM jsonb_array_elements(t.rules) r
	WHERE (r ->> 'enabled')::boolean
		AND (r -> 'propertyIds' = '[]'::jsonb OR r -> 'propertyIds' ? coalesce((SELECT br.placement ->> 'channelPropertyId'
			FROM "booking_room" br WHERE br.booking_id = b.id AND br.placement IS NOT NULL ORDER BY br.id LIMIT 1), b.property_id::text))
		AND (r -> 'channels' = '[]'::jsonb OR EXISTS (
			SELECT 1 FROM jsonb_array_elements_text(r -> 'channels') c WHERE channel_key_of(c) = channel_key_of(b.ota_name))))
FROM "booking" b WHERE b.id = t.booking_id AND t.rules <> '[]'::jsonb;--> statement-breakpoint
DROP FUNCTION channel_key_of(text);--> statement-breakpoint
ALTER TABLE "booking_room" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "booking" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "booking_terms" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "property" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "booking_engine_settings" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "payment_schedule" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "payment_rule" CASCADE;--> statement-breakpoint
ALTER TABLE "payment_plan" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "payment_plan" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "payment_plan" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "payment_plan" TO pms_app;
