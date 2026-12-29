-- spec 13 PRIV-1: who the guest is stands sealed in one place, and can be forgotten there.
-- Rows written before keep their old form until the night job (`retention.purge`) has sealed them.
ALTER TABLE "booking_revision" ALTER COLUMN "raw_payload" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "booking_revision" ADD COLUMN "raw_sealed" text;--> statement-breakpoint
ALTER TABLE "booking_request" ADD COLUMN "guest_name_enc" text;--> statement-breakpoint
CREATE INDEX "booking_revision_open_idx" ON "booking_revision" USING btree ("org_id","id") WHERE "booking_revision"."raw_payload" is not null;--> statement-breakpoint
CREATE INDEX "inbound_webhook_open_idx" ON "inbound_webhook" USING btree ("org_id") WHERE "inbound_webhook"."payload" ? 'property_id';--> statement-breakpoint
-- BK-4: the history is append-only. What the channel sent can be forgotten and never rewritten; the
-- one change a row can see is that its message is sealed and the guest taken out of what was read.
CREATE OR REPLACE FUNCTION booking_revision_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  sealing boolean := OLD.raw_payload IS NOT NULL AND NEW.raw_payload IS NULL;
BEGIN
  IF NEW.system_id IS DISTINCT FROM OLD.system_id
    OR NEW.channex_revision_id IS DISTINCT FROM OLD.channex_revision_id
    OR NEW.booking_id IS DISTINCT FROM OLD.booking_id
    OR (NEW.raw_payload IS DISTINCT FROM OLD.raw_payload AND NOT sealing)
    OR (NEW.raw_sealed IS DISTINCT FROM OLD.raw_sealed AND NEW.raw_sealed IS NOT NULL AND NOT sealing)
    OR (NEW.normalised IS DISTINCT FROM OLD.normalised AND NOT sealing)
  THEN
    RAISE EXCEPTION 'booking_revision is append-only';
  END IF;
  RETURN NEW;
END $$;
