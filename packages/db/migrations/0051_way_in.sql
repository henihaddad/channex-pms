-- How guests get into a place, or into one of its rooms (spec 08 §8.4a).
CREATE TABLE "way_in" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"unit_id" uuid,
	"way" text NOT NULL,
	"opens" text DEFAULT 'door' NOT NULL,
	"code_enc" text,
	"code_masked" text,
	"digits" integer DEFAULT 6 NOT NULL,
	"setter" text DEFAULT 'office' NOT NULL,
	"notes" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"main_locale" text DEFAULT 'en' NOT NULL,
	"staff_note_enc" text,
	"since" timestamp with time zone NOT NULL,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "way_in_way" CHECK (way in ('fixed', 'per_guest', 'met')),
	CONSTRAINT "way_in_opens" CHECK (opens in ('door', 'key_box')),
	CONSTRAINT "way_in_setter" CHECK (setter in ('office', 'cleaner')),
	CONSTRAINT "way_in_digits" CHECK (digits between 4 and 8),
	-- a code is kept where it is the same for everybody, and nowhere else
	CONSTRAINT "way_in_code" CHECK ((way = 'fixed') = (code_enc is not null) and (code_enc is null) = (code_masked is null)),
	-- somebody lets guests into the place, not into each room
	CONSTRAINT "way_in_room" CHECK (unit_id is null or way <> 'met')
);
--> statement-breakpoint
ALTER TABLE "way_in" ADD CONSTRAINT "way_in_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "way_in" ADD CONSTRAINT "way_in_property_id_property_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."property"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "way_in" ADD CONSTRAINT "way_in_unit_id_unit_id_fk" FOREIGN KEY ("unit_id") REFERENCES "public"."unit"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "way_in_org_idx" ON "way_in" USING btree ("org_id","property_id");--> statement-breakpoint
CREATE UNIQUE INDEX "way_in_place_idx" ON "way_in" USING btree ("property_id") WHERE unit_id is null;--> statement-breakpoint
CREATE UNIQUE INDEX "way_in_room_idx" ON "way_in" USING btree ("unit_id") WHERE unit_id is not null;--> statement-breakpoint
ALTER TABLE "way_in" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "way_in" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "way_in" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "way_in" TO pms_app;--> statement-breakpoint
ALTER TABLE "access_credential" RENAME COLUMN "type" TO "opens";--> statement-breakpoint
ALTER TABLE "access_credential" ALTER COLUMN "opens" SET DEFAULT 'door';--> statement-breakpoint
ALTER TABLE "access_credential" ADD COLUMN "made_by" text DEFAULT 'hand' NOT NULL;--> statement-breakpoint
ALTER TABLE "access_credential" ADD COLUMN "set_from" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "access_credential" ADD COLUMN "set_to" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "access_credential" ADD COLUMN "removed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "access_credential" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "unit" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- Codes given out by the booking site were invented: no door knows them until somebody sets them there.
-- Those somebody made by hand were for the lock they stood in front of. A code of the only room is the place's.
UPDATE "access_credential" c SET
  opens = CASE WHEN c.opens = 'lockbox' THEN 'key_box' ELSE 'door' END,
  made_by = CASE WHEN c.issued_by IN ('booking_engine', 'system:inv-14') THEN 'guest' ELSE 'hand' END,
  set_at = CASE WHEN c.issued_by IN ('booking_engine', 'system:inv-14') AND c.revoked_at IS NULL AND c.valid_to > now() THEN NULL ELSE c.set_at END,
  set_from = CASE WHEN c.issued_by IN ('booking_engine', 'system:inv-14') THEN NULL ELSE c.valid_from END,
  set_to = CASE WHEN c.issued_by IN ('booking_engine', 'system:inv-14') THEN NULL ELSE c.valid_to END,
  provider_ref = CASE WHEN c.provider_ref LIKE 'fake-lock:%' THEN NULL ELSE c.provider_ref END,
  unit_id = CASE WHEN EXISTS (SELECT 1 FROM "unit" u WHERE u.id = c.unit_id AND u.is_system_managed) THEN NULL ELSE c.unit_id END,
  removed_at = c.revoked_at,
  revoke_reason = CASE
    WHEN c.revoked_at IS NULL THEN NULL
    WHEN c.revoke_reason = 'booking cancelled' THEN 'cancelled'
    WHEN c.revoke_reason = 'did not come' THEN 'no_show'
    WHEN c.revoke_reason = 'room changed' THEN 'room_changed'
    WHEN c.revoke_reason IN ('dates changed', 'times changed') THEN 'dates_changed'
    ELSE 'by_hand' END
WHERE c.removed_at IS NULL;--> statement-breakpoint
ALTER TABLE "unit" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "access_credential" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "access_credential" ADD CONSTRAINT "access_credential_opens" CHECK (opens in ('door', 'key_box'));--> statement-breakpoint
ALTER TABLE "access_credential" ADD CONSTRAINT "access_credential_made_by" CHECK (made_by in ('fixed', 'guest', 'hand'));--> statement-breakpoint
ALTER TABLE "access_credential" ADD CONSTRAINT "access_credential_set_hours" CHECK ((set_from is null) = (set_to is null) and (set_from is null or set_at is not null));--> statement-breakpoint
DROP INDEX "access_credential_to_set_idx";--> statement-breakpoint
CREATE INDEX "access_credential_to_set_idx" ON "access_credential" USING btree ("org_id","valid_from") WHERE "access_credential"."revoked_at" is null and ("access_credential"."set_at" is null or "access_credential"."set_from" > "access_credential"."valid_from" or "access_credential"."set_to" < "access_credential"."valid_to" or "access_credential"."valid_from" - "access_credential"."set_from" >= interval '12 hours' or "access_credential"."set_to" - "access_credential"."valid_to" >= interval '12 hours');--> statement-breakpoint
CREATE INDEX "access_credential_place_idx" ON "access_credential" USING btree ("property_id","valid_to");--> statement-breakpoint
CREATE INDEX "access_credential_to_take_off_idx" ON "access_credential" USING btree ("org_id","valid_to") WHERE "access_credential"."revoked_at" is not null and "access_credential"."set_at" is not null and "access_credential"."removed_at" is null and "access_credential"."made_by" <> 'fixed';
