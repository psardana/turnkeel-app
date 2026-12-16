CREATE TABLE "posts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"asset_id" uuid,
	"title" text,
	"channel" text NOT NULL,
	"text" text NOT NULL,
	"thread" text[],
	"poll" text[],
	"file_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"scheduled_at" timestamp with time zone,
	"planned_at" date,
	"planned_note" text,
	"manual" boolean DEFAULT false NOT NULL,
	"how" text,
	"link" text,
	"status" text NOT NULL,
	"approved_by_kind" text,
	"approved_by_id" uuid,
	"approved_at" timestamp with time zone,
	"result" jsonb,
	"error" text,
	"source" jsonb,
	"text_by" text NOT NULL,
	"text_draft" text,
	"rev" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"created_by_kind" text NOT NULL,
	"created_by_id" uuid NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by_kind" text NOT NULL,
	"updated_by_id" uuid NOT NULL,
	CONSTRAINT "posts_status_check" CHECK ("posts"."status" in ('draft', 'needs_ok', 'approved', 'sending', 'posted', 'skipped', 'failed')),
	CONSTRAINT "posts_text_by_check" CHECK ("posts"."text_by" in ('user', 'outside', 'agent', 'system')),
	CONSTRAINT "posts_text_draft_check" CHECK ("posts"."text_draft" is null or "posts"."text_draft" = 'assistant'),
	CONSTRAINT "posts_approved_by_check" CHECK (("posts"."approved_by_kind" is null and "posts"."approved_by_id" is null and "posts"."approved_at" is null) or ("posts"."approved_by_kind" = 'user' and "posts"."approved_by_id" is not null and "posts"."approved_at" is not null)),
	CONSTRAINT "posts_approval_check" CHECK ("posts"."status" not in ('approved', 'sending') or "posts"."approved_by_id" is not null),
	CONSTRAINT "posts_rev_check" CHECK ("posts"."rev" >= 1)
);
--> statement-breakpoint
CREATE TABLE "review_seen" (
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"seen_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "posts" ADD CONSTRAINT "posts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posts" ADD CONSTRAINT "posts_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posts" ADD CONSTRAINT "posts_workspace_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_seen" ADD CONSTRAINT "review_seen_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_seen" ADD CONSTRAINT "review_seen_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_seen" ADD CONSTRAINT "review_seen_workspace_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "posts_project_idx" ON "posts" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "posts_status_scheduled_idx" ON "posts" USING btree ("status","scheduled_at");--> statement-breakpoint
CREATE INDEX "posts_file_ids_idx" ON "posts" USING gin ("file_ids");--> statement-breakpoint
CREATE UNIQUE INDEX "review_seen_project_user_key" ON "review_seen" USING btree ("project_id","user_id");