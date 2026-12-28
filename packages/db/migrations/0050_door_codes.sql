-- A door code is told to its guest once the door knows it (spec 08 OPS-15). Those given out so far were
-- told as soon as they were made; they stay as they are.
ALTER TABLE "access_credential" ADD COLUMN "set_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "access_credential" ADD COLUMN "set_by" uuid;--> statement-breakpoint
ALTER TABLE "access_credential" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
UPDATE "access_credential" SET "set_at" = "issued_at" WHERE "set_at" IS NULL;--> statement-breakpoint
ALTER TABLE "access_credential" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX "access_credential_to_set_idx" ON "access_credential" USING btree ("org_id","valid_from") WHERE "access_credential"."set_at" is null and "access_credential"."revoked_at" is null;--> statement-breakpoint
-- Two deliveries that run at once must not send the same message twice.
ALTER TABLE "message" ADD COLUMN "sending_since" timestamp with time zone;
