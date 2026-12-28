-- The questions the pages and the worker ask all day (the house times of a place, the first photo of it,
-- who arrives over all places, the stays of one guest, when a channel last took a price) had no index:
-- each read the rows of every customer, so every page got slower with each new one.
CREATE INDEX "org_membership_org_idx" ON "org_membership" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "property_group_membership_property_idx" ON "property_group_membership" USING btree ("property_id");--> statement-breakpoint
CREATE INDEX "property_group_membership_org_idx" ON "property_group_membership" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "otb_snapshot_org_idx" ON "otb_snapshot" USING btree ("org_id","stay_date");--> statement-breakpoint
CREATE INDEX "availability_day_synced_idx" ON "availability_day" USING btree ("property_id","synced_at") WHERE synced_at is not null;--> statement-breakpoint
CREATE INDEX "rate_day_synced_idx" ON "rate_day" USING btree ("property_id","synced_at") WHERE synced_at is not null;--> statement-breakpoint
CREATE INDEX "rate_plan_org_idx" ON "rate_plan" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "room_type_org_idx" ON "room_type" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "sync_operation_org_idx" ON "sync_operation" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "booking_org_arrival_idx" ON "booking" USING btree ("org_id","arrival_date");--> statement-breakpoint
CREATE INDEX "booking_org_departure_idx" ON "booking" USING btree ("org_id","departure_date");--> statement-breakpoint
CREATE INDEX "booking_guest_idx" ON "booking" USING btree ("guest_id");--> statement-breakpoint
CREATE INDEX "booking_room_day_org_date_idx" ON "booking_room_day" USING btree ("org_id","date");--> statement-breakpoint
CREATE INDEX "payment_instrument_booking_idx" ON "payment_instrument" USING btree ("booking_id");--> statement-breakpoint
CREATE INDEX "payment_instrument_vcc_idx" ON "payment_instrument" USING btree ("org_id","vcc_effective_to") WHERE vcc_effective_to is not null;--> statement-breakpoint
CREATE INDEX "photo_property_idx" ON "photo" USING btree ("property_id","position","id");--> statement-breakpoint
CREATE INDEX "policy_property_idx" ON "policy" USING btree ("property_id","id");--> statement-breakpoint
CREATE INDEX "season_org_idx" ON "season" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "tax_set_property_idx" ON "tax_set" USING btree ("property_id");--> statement-breakpoint
CREATE INDEX "unit_org_idx" ON "unit" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "channel_account_org_idx" ON "channel_account" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "channel_connection_org_idx" ON "channel_connection" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "crew_org_idx" ON "crew" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "crew_member_user_idx" ON "crew_member" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "owner_user_idx" ON "owner" USING btree ("user_id") WHERE user_id is not null;--> statement-breakpoint
CREATE INDEX "fact_booking_org_booked_idx" ON "fact_booking" USING btree ("org_id","booked_date");--> statement-breakpoint
CREATE INDEX "fact_booking_org_arrival_idx" ON "fact_booking" USING btree ("org_id","arrival_date");--> statement-breakpoint
CREATE INDEX "booking_hold_booking_idx" ON "booking_hold" USING btree ("booking_id") WHERE booking_id is not null;