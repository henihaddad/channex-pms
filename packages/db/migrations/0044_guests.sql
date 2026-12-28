-- spec 03 §3.5a: a guest row says how somebody booked, and rows of one person point at one of them;
-- fingerprints find what is sealed; a guest can be barred, can say no to news, and can be forgotten.
CREATE TABLE "guest_apart" (
	"org_id" uuid NOT NULL,
	"guest_id" uuid NOT NULL,
	"other_id" uuid NOT NULL,
	"said_by" uuid,
	"said_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "guest_apart_guest_id_other_id_pk" PRIMARY KEY("guest_id","other_id")
);
--> statement-breakpoint
DROP INDEX "guest_dedupe_idx";--> statement-breakpoint
ALTER TABLE "guest" ALTER COLUMN "dedupe_hash" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "guest" ADD COLUMN "same_as" uuid;--> statement-breakpoint
ALTER TABLE "guest" ADD COLUMN "email_key" text;--> statement-breakpoint
ALTER TABLE "guest" ADD COLUMN "phone_key" text;--> statement-breakpoint
ALTER TABLE "guest" ADD COLUMN "name_key" text;--> statement-breakpoint
ALTER TABLE "guest" ADD COLUMN "keys_version" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "guest" ADD COLUMN "email_lent" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "guest" ADD COLUMN "phone_lent" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "guest" ADD COLUMN "news_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "guest" ADD COLUMN "no_news_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "guest" ADD COLUMN "barred_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "guest" ADD COLUMN "barred_by" uuid;--> statement-breakpoint
ALTER TABLE "guest" ADD COLUMN "barred_why_enc" text;--> statement-breakpoint
ALTER TABLE "message_thread" ADD COLUMN "erased_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "review" ADD COLUMN "erased_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "guest_apart" ADD CONSTRAINT "guest_apart_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guest_apart" ADD CONSTRAINT "guest_apart_guest_id_guest_id_fk" FOREIGN KEY ("guest_id") REFERENCES "public"."guest"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guest_apart" ADD CONSTRAINT "guest_apart_other_id_guest_id_fk" FOREIGN KEY ("other_id") REFERENCES "public"."guest"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "guest_apart_other_idx" ON "guest_apart" USING btree ("other_id");--> statement-breakpoint
CREATE INDEX "guest_apart_org_idx" ON "guest_apart" USING btree ("org_id");--> statement-breakpoint
ALTER TABLE "guest" ADD CONSTRAINT "guest_same_as_guest_id_fk" FOREIGN KEY ("same_as") REFERENCES "public"."guest"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "booking_guest_idx" ON "booking" USING btree ("guest_id");--> statement-breakpoint
CREATE INDEX "guest_same_as_idx" ON "guest" USING btree ("same_as") WHERE same_as is not null;--> statement-breakpoint
CREATE INDEX "guest_email_key_idx" ON "guest" USING btree ("org_id","email_key") WHERE email_key is not null;--> statement-breakpoint
CREATE INDEX "guest_phone_key_idx" ON "guest" USING btree ("org_id","phone_key") WHERE phone_key is not null;--> statement-breakpoint
CREATE INDEX "guest_name_key_idx" ON "guest" USING btree ("org_id","name_key") WHERE name_key is not null;--> statement-breakpoint
CREATE INDEX "guest_barred_idx" ON "guest" USING btree ("org_id") WHERE barred_at is not null;--> statement-breakpoint
CREATE INDEX "guest_org_idx" ON "guest" USING btree ("org_id","keys_version");--> statement-breakpoint
CREATE INDEX "note_pinned_idx" ON "note" USING btree ("org_id") WHERE pinned;--> statement-breakpoint
CREATE INDEX "message_thread_guest_idx" ON "message_thread" USING btree ("guest_id");
--> statement-breakpoint
ALTER TABLE "guest" ADD CONSTRAINT guest_not_itself CHECK (same_as <> id);
--> statement-breakpoint
ALTER TABLE "guest" ADD CONSTRAINT guest_barred_says_why CHECK ((barred_at IS NULL) = (barred_why_enc IS NULL));
--> statement-breakpoint
ALTER TABLE "guest_apart" ADD CONSTRAINT guest_apart_order CHECK (guest_id < other_id);
--> statement-breakpoint
ALTER TABLE "guest_apart" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "guest_apart" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "guest_apart" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "guest_apart" TO pms_app;
--> statement-breakpoint
-- INV-13: a sent statement never changes, with one exception: the name of a guest who was forgotten
-- (spec 08 GST-6) becomes 'Guest'. No amount, no day and no other word can change with it.
CREATE OR REPLACE FUNCTION owner_statement_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st text;
BEGIN
  IF TG_OP = 'DELETE' AND purging(OLD.org_id) THEN RETURN OLD; END IF;
  SELECT state INTO st FROM owner_statement WHERE id = COALESCE(NEW.statement_id, OLD.statement_id);
  IF st IN ('sent', 'paid') AND NOT (
    TG_OP = 'UPDATE' AND to_jsonb(NEW) - 'description' = to_jsonb(OLD) - 'description'
    AND to_jsonb(NEW) ->> 'description' = regexp_replace(to_jsonb(OLD) ->> 'description', '^.*( · [^·]* · [^·]*)$', 'Guest\1')
  ) THEN RAISE EXCEPTION 'statement is sent; lines are immutable (INV-13)'; END IF;
  RETURN COALESCE(NEW, OLD);
END $$;
