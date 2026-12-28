CREATE INDEX "property_group_membership_property_idx" ON "property_group_membership" USING btree ("property_id");--> statement-breakpoint
CREATE INDEX "booking_updated_idx" ON "booking" USING btree ("updated_at");--> statement-breakpoint
CREATE INDEX "booking_guest_idx" ON "booking" USING btree ("guest_id");--> statement-breakpoint
CREATE INDEX "photo_property_idx" ON "photo" USING btree ("property_id","position");--> statement-breakpoint
CREATE INDEX "policy_property_idx" ON "policy" USING btree ("property_id");--> statement-breakpoint
CREATE INDEX "folio_property_idx" ON "folio" USING btree ("property_id");--> statement-breakpoint
CREATE INDEX "folio_line_created_idx" ON "folio_line" USING brin ("created_at");--> statement-breakpoint
CREATE INDEX "stay_state_booking_idx" ON "stay_state" USING btree ("booking_id");--> statement-breakpoint
CREATE INDEX "unit_block_room_type_idx" ON "unit_block" USING btree ("room_type_id");--> statement-breakpoint
CREATE INDEX "message_thread_guest_idx" ON "message_thread" USING btree ("guest_id");--> statement-breakpoint
CREATE INDEX "review_booking_idx" ON "review" USING btree ("booking_id");