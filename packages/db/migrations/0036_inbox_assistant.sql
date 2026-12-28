CREATE TABLE "assistant_connection" (
	"org_id" uuid PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"base_url" text,
	"model" text NOT NULL,
	"model_name" text NOT NULL,
	"key_enc" text,
	"key_hint" text,
	"features" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"tone" text DEFAULT 'friendly' NOT NULL,
	"instructions" text,
	"accepted_by" uuid NOT NULL,
	"accepted_at" timestamp with time zone NOT NULL,
	"last_ok_at" timestamp with time zone,
	"last_error" text,
	"last_error_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "message" ADD COLUMN "translation_enc" text;--> statement-breakpoint
ALTER TABLE "message" ADD COLUMN "translation_lang" text;--> statement-breakpoint
ALTER TABLE "assistant_connection" ADD CONSTRAINT "assistant_connection_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_connection" ADD CONSTRAINT "assistant_connection_accepted_by_user_id_fk" FOREIGN KEY ("accepted_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_connection" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "assistant_connection" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON "assistant_connection" USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "assistant_connection" TO pms_app;
--> statement-breakpoint
-- Claude always takes a key and never an address of its own; a model on the operator's server needs one.
ALTER TABLE "assistant_connection" ADD CONSTRAINT assistant_connection_provider CHECK (
  (provider = 'claude' AND base_url IS NULL AND key_enc IS NOT NULL)
  OR (provider = 'compatible' AND base_url IS NOT NULL));
--> statement-breakpoint
ALTER TABLE "assistant_connection" ADD CONSTRAINT assistant_connection_tone CHECK (tone IN ('friendly', 'neutral', 'formal'));
--> statement-breakpoint
ALTER TABLE "message" ADD CONSTRAINT message_translation_has_language CHECK ((translation_enc IS NULL) = (translation_lang IS NULL));
