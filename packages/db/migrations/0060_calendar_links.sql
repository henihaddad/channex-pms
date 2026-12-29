-- Calendar links (spec 06 §6.7a): the calendars of sites that have no connection, what each range of
-- nights in them means here, and the closed nights that stand for it on this listing's calendar.
CREATE TABLE "calendar_link" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"room_type_id" uuid NOT NULL,
	"name" text NOT NULL,
	"site" text NOT NULL,
	"url_enc" text NOT NULL,
	"url_host" text NOT NULL,
	"url_hash" text NOT NULL,
	"take_closed" boolean DEFAULT true NOT NULL,
	"state" text DEFAULT 'active' NOT NULL,
	"next_read_at" timestamp with time zone DEFAULT now() NOT NULL,
	"read_at" timestamp with time zone,
	"tried_at" timestamp with time zone,
	"failing_since" timestamp with time zone,
	"problem" text,
	"empty_since" timestamp with time zone,
	"left_out" jsonb,
	"etag" text,
	"last_modified" text,
	"fetched_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "calendar_link_entry" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"link_id" uuid NOT NULL,
	"date_from" date NOT NULL,
	"date_to" date NOT NULL,
	"kind" text NOT NULL,
	"summary_enc" text,
	"outcome" text NOT NULL,
	"booking_id" uuid,
	"block_id" uuid,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"alone_since" timestamp with time zone,
	"settled_at" timestamp with time zone,
	"settled_by" uuid,
	"gone_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "unit_block" ADD COLUMN "calendar_link_id" uuid;--> statement-breakpoint
ALTER TABLE "calendar_link" ADD CONSTRAINT "calendar_link_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_link" ADD CONSTRAINT "calendar_link_property_id_property_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."property"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_link" ADD CONSTRAINT "calendar_link_room_type_id_room_type_id_fk" FOREIGN KEY ("room_type_id") REFERENCES "public"."room_type"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_link_entry" ADD CONSTRAINT "calendar_link_entry_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_link_entry" ADD CONSTRAINT "calendar_link_entry_link_id_calendar_link_id_fk" FOREIGN KEY ("link_id") REFERENCES "public"."calendar_link"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_link_entry" ADD CONSTRAINT "calendar_link_entry_booking_id_booking_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."booking"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "calendar_link_room_type_idx" ON "calendar_link" USING btree ("room_type_id");--> statement-breakpoint
CREATE INDEX "calendar_link_property_idx" ON "calendar_link" USING btree ("property_id");--> statement-breakpoint
CREATE INDEX "calendar_link_due_idx" ON "calendar_link" USING btree ("org_id","next_read_at") WHERE "calendar_link"."state" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "calendar_link_address_uq" ON "calendar_link" USING btree ("room_type_id","url_hash") WHERE "calendar_link"."state" <> 'removed';--> statement-breakpoint
CREATE INDEX "calendar_link_entry_link_idx" ON "calendar_link_entry" USING btree ("link_id","date_to");--> statement-breakpoint
CREATE INDEX "calendar_link_entry_booking_idx" ON "calendar_link_entry" USING btree ("booking_id");--> statement-breakpoint
CREATE INDEX "calendar_link_entry_block_idx" ON "calendar_link_entry" USING btree ("block_id") WHERE "calendar_link_entry"."block_id" is not null;--> statement-breakpoint
CREATE INDEX "calendar_link_entry_org_idx" ON "calendar_link_entry" USING btree ("org_id","date_to");
--> statement-breakpoint
ALTER TABLE "calendar_link" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "calendar_link" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "calendar_link" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "calendar_link" TO pms_app;
--> statement-breakpoint
ALTER TABLE "calendar_link_entry" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "calendar_link_entry" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "calendar_link_entry" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "calendar_link_entry" TO pms_app;
