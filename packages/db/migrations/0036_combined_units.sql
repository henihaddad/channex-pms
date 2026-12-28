-- Combined units (spec 06 §6.2a): what a room type is made of, how many of it are gone because the
-- place was sold another way, and the nights sold twice (§6.2b). And where a person put a stay, so
-- that the next change from the channel does not put it back (spec 05 BK-9, spec 08 §8.4b).
CREATE TABLE "room_type_part" (
	"org_id" uuid NOT NULL,
	"whole_id" uuid NOT NULL,
	"part_id" uuid NOT NULL,
	"units" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "room_type_part_whole_id_part_id_pk" PRIMARY KEY("whole_id","part_id")
);
--> statement-breakpoint
CREATE TABLE "stay_move" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"booking_id" uuid NOT NULL,
	"booking_room_id" uuid NOT NULL,
	"from_room_type_id" uuid NOT NULL,
	"from_rate_plan_id" uuid,
	"from_unit_id" uuid,
	"to_room_type_id" uuid NOT NULL,
	"block_id" uuid,
	"moved_by" uuid,
	"moved_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DROP INDEX "turnover_task_key_idx";--> statement-breakpoint
ALTER TABLE "availability_day" ADD COLUMN "taken" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "availability_day" ADD COLUMN "overbooked" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "booking_room" ADD COLUMN "placement" jsonb;--> statement-breakpoint
ALTER TABLE "booking_room" ADD COLUMN "here_since" date;--> statement-breakpoint
ALTER TABLE "access_credential" ADD COLUMN "revoke_after" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "fact_room_night" ADD COLUMN "rooms" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "room_type_part" ADD CONSTRAINT "room_type_part_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_type_part" ADD CONSTRAINT "room_type_part_whole_id_room_type_id_fk" FOREIGN KEY ("whole_id") REFERENCES "public"."room_type"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_type_part" ADD CONSTRAINT "room_type_part_part_id_room_type_id_fk" FOREIGN KEY ("part_id") REFERENCES "public"."room_type"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stay_move" ADD CONSTRAINT "stay_move_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stay_move" ADD CONSTRAINT "stay_move_booking_id_booking_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."booking"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stay_move" ADD CONSTRAINT "stay_move_from_room_type_id_room_type_id_fk" FOREIGN KEY ("from_room_type_id") REFERENCES "public"."room_type"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stay_move" ADD CONSTRAINT "stay_move_to_room_type_id_room_type_id_fk" FOREIGN KEY ("to_room_type_id") REFERENCES "public"."room_type"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "room_type_part_part_idx" ON "room_type_part" USING btree ("part_id");--> statement-breakpoint
CREATE INDEX "room_type_part_org_idx" ON "room_type_part" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "stay_move_booking_idx" ON "stay_move" USING btree ("booking_id","moved_at");--> statement-breakpoint
CREATE INDEX "stay_move_org_idx" ON "stay_move" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "stay_move_from_idx" ON "stay_move" USING btree ("from_room_type_id");--> statement-breakpoint
CREATE INDEX "stay_move_to_idx" ON "stay_move" USING btree ("to_room_type_id");--> statement-breakpoint
CREATE INDEX "availability_day_taken_idx" ON "availability_day" USING btree ("property_id","date") WHERE taken > 0;--> statement-breakpoint
CREATE INDEX "availability_day_overbooked_idx" ON "availability_day" USING btree ("org_id","date") WHERE overbooked > 0;--> statement-breakpoint
CREATE INDEX "booking_room_here_since_idx" ON "booking_room" USING btree ("id") WHERE here_since is not null;--> statement-breakpoint
CREATE INDEX "access_credential_ending_idx" ON "access_credential" USING btree ("revoke_after") WHERE revoke_after is not null and revoked_at is null;--> statement-breakpoint
CREATE UNIQUE INDEX "turnover_task_key_idx" ON "turnover_task" USING btree ("unit_id","date","type") WHERE state <> 'cancelled';
--> statement-breakpoint
ALTER TABLE "room_type_part" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "room_type_part" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "room_type_part" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "room_type_part" TO pms_app;
--> statement-breakpoint
ALTER TABLE "stay_move" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "stay_move" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "stay_move" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "stay_move" TO pms_app;
--> statement-breakpoint
ALTER TABLE "room_type_part" ADD CONSTRAINT room_type_part_shape CHECK (whole_id <> part_id AND units BETWEEN 1 AND 100);
