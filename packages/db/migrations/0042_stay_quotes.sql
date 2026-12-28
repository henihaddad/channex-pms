CREATE TABLE "stay_quote" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"room_type_id" uuid NOT NULL,
	"rate_plan_id" uuid NOT NULL,
	"arrival_date" date NOT NULL,
	"departure_date" date NOT NULL,
	"adults" integer NOT NULL,
	"children" integer DEFAULT 0 NOT NULL,
	"child_ages" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"quote" jsonb NOT NULL,
	"list_minor" bigint,
	"extras" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"pay_now" jsonb NOT NULL,
	"guest_enc" text,
	"words_enc" text,
	"language" text DEFAULT 'en' NOT NULL,
	"valid_until" timestamp with time zone NOT NULL,
	"keep_free" boolean DEFAULT false NOT NULL,
	"remind" boolean DEFAULT true NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"token_hash" text NOT NULL,
	"token_enc" text NOT NULL,
	"sent_at" timestamp with time zone,
	"seen_at" timestamp with time zone,
	"reminded_at" timestamp with time zone,
	"accepted_at" timestamp with time zone,
	"booking_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stay_quote_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
ALTER TABLE "booking_hold" ADD COLUMN "payment_started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "booking_hold" ADD COLUMN "payment_check_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "booking_hold" ADD COLUMN "stay_quote_id" uuid;--> statement-breakpoint
ALTER TABLE "stay_quote" ADD CONSTRAINT "stay_quote_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stay_quote" ADD CONSTRAINT "stay_quote_property_id_property_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."property"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stay_quote" ADD CONSTRAINT "stay_quote_room_type_id_room_type_id_fk" FOREIGN KEY ("room_type_id") REFERENCES "public"."room_type"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stay_quote" ADD CONSTRAINT "stay_quote_rate_plan_id_rate_plan_id_fk" FOREIGN KEY ("rate_plan_id") REFERENCES "public"."rate_plan"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stay_quote" ADD CONSTRAINT "stay_quote_booking_id_booking_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."booking"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "stay_quote_property_idx" ON "stay_quote" USING btree ("property_id");--> statement-breakpoint
CREATE INDEX "stay_quote_open_idx" ON "stay_quote" USING btree ("org_id","valid_until") WHERE "stay_quote"."state" = 'open';--> statement-breakpoint
CREATE INDEX "stay_quote_booking_idx" ON "stay_quote" USING btree ("booking_id") WHERE "stay_quote"."booking_id" is not null;--> statement-breakpoint
ALTER TABLE "booking_hold" ADD CONSTRAINT "booking_hold_stay_quote_id_stay_quote_id_fk" FOREIGN KEY ("stay_quote_id") REFERENCES "public"."stay_quote"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "booking_hold_payment_check_idx" ON "booking_hold" USING btree ("payment_check_at") WHERE "booking_hold"."payment_check_at" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "booking_hold_stay_quote_uq" ON "booking_hold" USING btree ("stay_quote_id") WHERE "booking_hold"."state" = 'held';
--> statement-breakpoint
ALTER TABLE "stay_quote" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "stay_quote" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "stay_quote" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "stay_quote" TO pms_app;
