-- Money on its way back to a guest's card (spec 10 §10.4b, PAY-9): a refund is written down before the processor is
-- asked, so it says when that was and what came of it. `refund_ref` is what the processor calls the refund of a
-- deposit, or of a payment there was no use for; for a refund of a stay that stands in `provider_ref`.
ALTER TABLE "payment" ADD COLUMN "asked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payment" ADD COLUMN "last_error" text;--> statement-breakpoint
ALTER TABLE "deposit" ADD COLUMN "refund_ref" text;--> statement-breakpoint
ALTER TABLE "payment_attempt" ADD COLUMN "refund_ref" text;--> statement-breakpoint
CREATE INDEX "payment_going_back_idx" ON "payment" USING btree ("asked_at") WHERE state in ('refunding', 'failed');--> statement-breakpoint
ALTER TABLE "payment" ADD CONSTRAINT "payment_going_back" CHECK (state <> 'refunding' or (amount_minor < 0 and refund_of is not null and asked_at is not null));