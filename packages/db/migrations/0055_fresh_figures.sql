ALTER TABLE "unit_block" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
CREATE INDEX "booking_updated_idx" ON "booking" USING btree ("updated_at");--> statement-breakpoint
CREATE INDEX "folio_property_idx" ON "folio" USING btree ("property_id");--> statement-breakpoint
CREATE INDEX "folio_line_created_idx" ON "folio_line" USING brin ("created_at");--> statement-breakpoint
CREATE INDEX "stay_state_booking_idx" ON "stay_state" USING btree ("booking_id");