ALTER TABLE "agent_sessions" ADD COLUMN "created_by_token_id" uuid;--> statement-breakpoint
ALTER TABLE "asset_decisions" ADD COLUMN "hashes" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN "last_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "agent_sessions_token_created_idx" ON "agent_sessions" USING btree ("workspace_id","created_by_token_id","created_at");--> statement-breakpoint
UPDATE "assets" AS a SET "last_version" = coalesce((SELECT max(v."version") FROM "asset_variants" AS v WHERE v."asset_id" = a."id"), 0);--> statement-breakpoint
UPDATE "asset_decisions" AS d SET "hashes" = coalesce((SELECT jsonb_object_agg(lower(v."locale"), v."sha256") FROM "asset_variants" AS v WHERE v."asset_id" = d."asset_id" AND (d."versions" ->> lower(v."locale"))::int = v."version"), '{}'::jsonb);
