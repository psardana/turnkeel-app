CREATE TABLE "agent_sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"project_id" uuid,
	"tool" text NOT NULL,
	"external_id" text NOT NULL,
	"title" text NOT NULL,
	"state" text NOT NULL,
	"line" text NOT NULL,
	"needs_kind" text,
	"last_event_at" timestamp with time zone NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"open_tool_calls" integer DEFAULT 0 NOT NULL,
	"pr" jsonb,
	"card_id" uuid,
	"gate_id" uuid,
	"build_id" uuid,
	"title_set" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"created_by_kind" text NOT NULL,
	"created_by_id" uuid NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by_kind" text NOT NULL,
	"updated_by_id" uuid NOT NULL,
	CONSTRAINT "agent_sessions_state_check" CHECK ("agent_sessions"."state" in ('working', 'needs_you', 'idle', 'done', 'failed', 'stale', 'dismissed')),
	CONSTRAINT "agent_sessions_needs_check" CHECK (("agent_sessions"."state" = 'needs_you') = ("agent_sessions"."needs_kind" is not null)),
	CONSTRAINT "agent_sessions_open_calls_check" CHECK ("agent_sessions"."open_tool_calls" >= 0)
);
--> statement-breakpoint
CREATE TABLE "asset_decisions" (
	"asset_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"status" text NOT NULL,
	"by_kind" text NOT NULL,
	"by_id" uuid NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"versions" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "asset_groups" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"key" text NOT NULL,
	"title" text NOT NULL,
	"intro" text,
	"order" integer DEFAULT 0 NOT NULL,
	"hidden" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"created_by_kind" text NOT NULL,
	"created_by_id" uuid NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by_kind" text NOT NULL,
	"updated_by_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "asset_notes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"text" text NOT NULL,
	"rev" integer DEFAULT 1 NOT NULL,
	"at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "asset_variants" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"file_id" uuid,
	"text" text,
	"poster_file_id" uuid,
	"width" integer,
	"height" integer,
	"bytes" bigint,
	"sha256" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"changed_at" timestamp with time zone NOT NULL,
	"draft" text,
	CONSTRAINT "asset_variants_content_check" CHECK (("asset_variants"."file_id" is null) <> ("asset_variants"."text" is null))
);
--> statement-breakpoint
CREATE TABLE "assets" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"key" text NOT NULL,
	"group_id" uuid NOT NULL,
	"title" text NOT NULL,
	"kind" text NOT NULL,
	"note" text,
	"flags" text[] DEFAULT '{}'::text[] NOT NULL,
	"order" integer DEFAULT 0 NOT NULL,
	"proposed_by_kind" text NOT NULL,
	"proposed_by_id" uuid NOT NULL,
	"text_by" text NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"created_by_kind" text NOT NULL,
	"created_by_id" uuid NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by_kind" text NOT NULL,
	"updated_by_id" uuid NOT NULL,
	CONSTRAINT "assets_kind_check" CHECK ("assets"."kind" in ('image', 'video', 'text')),
	CONSTRAINT "assets_text_by_check" CHECK ("assets"."text_by" in ('user', 'outside', 'agent', 'system'))
);
--> statement-breakpoint
CREATE TABLE "builds" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"key" text NOT NULL,
	"title" text NOT NULL,
	"note" text,
	"platform" text NOT NULL,
	"version" text,
	"testers" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"posted_by_kind" text NOT NULL,
	"posted_by_id" uuid NOT NULL,
	"text_by" text NOT NULL,
	"source_file" text,
	"agent_read_at" timestamp with time zone,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"created_by_kind" text NOT NULL,
	"created_by_id" uuid NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by_kind" text NOT NULL,
	"updated_by_id" uuid NOT NULL,
	CONSTRAINT "builds_platform_check" CHECK ("builds"."platform" in ('ios', 'android', 'web', 'extension', 'other')),
	CONSTRAINT "builds_posted_by_kind_check" CHECK ("builds"."posted_by_kind" in ('user', 'agent', 'party')),
	CONSTRAINT "builds_text_by_check" CHECK ("builds"."text_by" in ('user', 'outside', 'agent', 'system'))
);
--> statement-breakpoint
CREATE TABLE "decisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid,
	"title" text NOT NULL,
	"words" text NOT NULL,
	"decided_by_kind" text,
	"decided_by_id" uuid,
	"decided_on" date,
	"status" text NOT NULL,
	"status_by_kind" text,
	"status_by_id" uuid,
	"status_at" timestamp with time zone,
	"context" text,
	"source" jsonb,
	"supersedes_id" uuid,
	"replaced_by_id" uuid,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"recorded_by_kind" text NOT NULL,
	"recorded_by_id" uuid NOT NULL,
	"text_by" text NOT NULL,
	"rev" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"created_by_kind" text NOT NULL,
	"created_by_id" uuid NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by_kind" text NOT NULL,
	"updated_by_id" uuid NOT NULL,
	CONSTRAINT "decisions_status_check" CHECK ("decisions"."status" in ('proposed', 'accepted', 'rejected', 'parked', 'done')),
	CONSTRAINT "decisions_text_by_check" CHECK ("decisions"."text_by" in ('user', 'outside', 'agent', 'system'))
);
--> statement-breakpoint
CREATE TABLE "feature_seen" (
	"workspace_id" uuid NOT NULL,
	"feature_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"seen_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "features" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"build_id" uuid NOT NULL,
	"key" text NOT NULL,
	"title" text NOT NULL,
	"summary" text,
	"order" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "files" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"storage_key" text NOT NULL,
	"name" text NOT NULL,
	"mime" text NOT NULL,
	"bytes" bigint NOT NULL,
	"sha256" text NOT NULL,
	"width" integer,
	"height" integer,
	"purpose" text NOT NULL,
	"uploaded_by_kind" text NOT NULL,
	"uploaded_by_id" uuid NOT NULL,
	"uploaded_with_token" uuid,
	"ready_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"created_by_kind" text NOT NULL,
	"created_by_id" uuid NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by_kind" text NOT NULL,
	"updated_by_id" uuid NOT NULL,
	CONSTRAINT "files_purpose_check" CHECK ("files"."purpose" in ('step_run', 'asset_variant', 'gate_evidence', 'doc_image', 'listing_file', 'post_media', 'receipt')),
	CONSTRAINT "files_bytes_check" CHECK ("files"."bytes" >= 0)
);
--> statement-breakpoint
CREATE TABLE "gate_evidence" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"gate_id" uuid NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"by_kind" text NOT NULL,
	"by_id" uuid NOT NULL,
	"text" text NOT NULL,
	"url" text,
	"file_id" uuid,
	"result" text
);
--> statement-breakpoint
CREATE TABLE "gates" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"key" text NOT NULL,
	"set" text DEFAULT 'launch' NOT NULL,
	"area" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"order" integer NOT NULL,
	"waits_on_kind" text NOT NULL,
	"waits_on_id" uuid NOT NULL,
	"pass" text NOT NULL,
	"check" jsonb,
	"due" date,
	"by_hand" boolean DEFAULT false NOT NULL,
	"where" text,
	"link" text,
	"state" text DEFAULT 'open' NOT NULL,
	"state_at" timestamp with time zone,
	"state_by_kind" text,
	"state_by_id" uuid,
	"held_change" jsonb,
	"changed_since_passed_at" timestamp with time zone,
	"source_file" text NOT NULL,
	"removed_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"created_by_kind" text NOT NULL,
	"created_by_id" uuid NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by_kind" text NOT NULL,
	"updated_by_id" uuid NOT NULL,
	CONSTRAINT "gates_pass_check" CHECK ("gates"."pass" in ('human', 'agent', 'check')),
	CONSTRAINT "gates_state_check" CHECK ("gates"."state" in ('open', 'passed', 'failed', 'na')),
	CONSTRAINT "gates_waits_on_kind_check" CHECK ("gates"."waits_on_kind" in ('user', 'agent', 'party')),
	CONSTRAINT "gates_check_check" CHECK (("gates"."pass" = 'check') = ("gates"."check" is not null))
);
--> statement-breakpoint
CREATE TABLE "step_marks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"build_id" uuid NOT NULL,
	"step_id" uuid,
	"feature_id" uuid,
	"user_id" uuid NOT NULL,
	"done" boolean NOT NULL,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "step_marks_one_target_check" CHECK (("step_marks"."step_id" is null) <> ("step_marks"."feature_id" is null))
);
--> statement-breakpoint
CREATE TABLE "step_notes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"build_id" uuid NOT NULL,
	"step_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"text" text NOT NULL,
	"rev" integer DEFAULT 1 NOT NULL,
	"at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "step_replies" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"build_id" uuid NOT NULL,
	"step_id" uuid NOT NULL,
	"by_kind" text NOT NULL,
	"by_id" uuid NOT NULL,
	"text" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"source_kind" text,
	"source_ref" text
);
--> statement-breakpoint
CREATE TABLE "steps" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"build_id" uuid NOT NULL,
	"feature_id" uuid NOT NULL,
	"key" text NOT NULL,
	"n" integer NOT NULL,
	"text" text NOT NULL,
	"expect" text,
	"created_at" timestamp with time zone NOT NULL,
	"changed_at" timestamp with time zone,
	"removed_at" timestamp with time zone,
	"agent_run" jsonb
);
--> statement-breakpoint
ALTER TABLE "agent_sessions" ADD CONSTRAINT "agent_sessions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_sessions" ADD CONSTRAINT "agent_sessions_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_sessions" ADD CONSTRAINT "agent_sessions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_sessions" ADD CONSTRAINT "agent_sessions_workspace_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agents"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_decisions" ADD CONSTRAINT "asset_decisions_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_decisions" ADD CONSTRAINT "asset_decisions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_groups" ADD CONSTRAINT "asset_groups_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_groups" ADD CONSTRAINT "asset_groups_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_notes" ADD CONSTRAINT "asset_notes_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_notes" ADD CONSTRAINT "asset_notes_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_notes" ADD CONSTRAINT "asset_notes_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_variants" ADD CONSTRAINT "asset_variants_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_variants" ADD CONSTRAINT "asset_variants_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_variants" ADD CONSTRAINT "asset_variants_file_id_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_variants" ADD CONSTRAINT "asset_variants_poster_file_id_files_id_fk" FOREIGN KEY ("poster_file_id") REFERENCES "public"."files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_group_id_asset_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."asset_groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "builds" ADD CONSTRAINT "builds_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "builds" ADD CONSTRAINT "builds_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "builds" ADD CONSTRAINT "builds_workspace_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feature_seen" ADD CONSTRAINT "feature_seen_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feature_seen" ADD CONSTRAINT "feature_seen_feature_id_features_id_fk" FOREIGN KEY ("feature_id") REFERENCES "public"."features"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feature_seen" ADD CONSTRAINT "feature_seen_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "features" ADD CONSTRAINT "features_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "features" ADD CONSTRAINT "features_build_id_builds_id_fk" FOREIGN KEY ("build_id") REFERENCES "public"."builds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gate_evidence" ADD CONSTRAINT "gate_evidence_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gate_evidence" ADD CONSTRAINT "gate_evidence_gate_id_gates_id_fk" FOREIGN KEY ("gate_id") REFERENCES "public"."gates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gate_evidence" ADD CONSTRAINT "gate_evidence_file_id_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gates" ADD CONSTRAINT "gates_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gates" ADD CONSTRAINT "gates_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gates" ADD CONSTRAINT "gates_workspace_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "step_marks" ADD CONSTRAINT "step_marks_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "step_marks" ADD CONSTRAINT "step_marks_build_id_builds_id_fk" FOREIGN KEY ("build_id") REFERENCES "public"."builds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "step_marks" ADD CONSTRAINT "step_marks_step_id_steps_id_fk" FOREIGN KEY ("step_id") REFERENCES "public"."steps"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "step_marks" ADD CONSTRAINT "step_marks_feature_id_features_id_fk" FOREIGN KEY ("feature_id") REFERENCES "public"."features"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "step_marks" ADD CONSTRAINT "step_marks_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "step_notes" ADD CONSTRAINT "step_notes_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "step_notes" ADD CONSTRAINT "step_notes_build_id_builds_id_fk" FOREIGN KEY ("build_id") REFERENCES "public"."builds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "step_notes" ADD CONSTRAINT "step_notes_step_id_steps_id_fk" FOREIGN KEY ("step_id") REFERENCES "public"."steps"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "step_notes" ADD CONSTRAINT "step_notes_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "step_replies" ADD CONSTRAINT "step_replies_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "step_replies" ADD CONSTRAINT "step_replies_build_id_builds_id_fk" FOREIGN KEY ("build_id") REFERENCES "public"."builds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "step_replies" ADD CONSTRAINT "step_replies_step_id_steps_id_fk" FOREIGN KEY ("step_id") REFERENCES "public"."steps"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "steps" ADD CONSTRAINT "steps_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "steps" ADD CONSTRAINT "steps_build_id_builds_id_fk" FOREIGN KEY ("build_id") REFERENCES "public"."builds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "steps" ADD CONSTRAINT "steps_feature_id_features_id_fk" FOREIGN KEY ("feature_id") REFERENCES "public"."features"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_sessions_agent_external_key" ON "agent_sessions" USING btree ("workspace_id","agent_id","external_id");--> statement-breakpoint
CREATE INDEX "agent_sessions_workspace_last_idx" ON "agent_sessions" USING btree ("workspace_id","last_event_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "asset_groups_project_key_lower_key" ON "asset_groups" USING btree ("project_id",lower("key"));--> statement-breakpoint
CREATE UNIQUE INDEX "asset_notes_asset_user_key" ON "asset_notes" USING btree ("asset_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "asset_variants_asset_locale_lower_key" ON "asset_variants" USING btree ("asset_id",lower("locale"));--> statement-breakpoint
CREATE UNIQUE INDEX "assets_project_key_lower_key" ON "assets" USING btree ("project_id",lower("key"));--> statement-breakpoint
CREATE UNIQUE INDEX "builds_project_key_lower_key" ON "builds" USING btree ("project_id",lower("key"));--> statement-breakpoint
CREATE UNIQUE INDEX "builds_workspace_id_id_key" ON "builds" USING btree ("workspace_id","id");--> statement-breakpoint
CREATE INDEX "decisions_workspace_idx" ON "decisions" USING btree ("workspace_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "feature_seen_feature_user_key" ON "feature_seen" USING btree ("feature_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "features_build_key_lower_key" ON "features" USING btree ("build_id",lower("key"));--> statement-breakpoint
CREATE UNIQUE INDEX "files_storage_key_key" ON "files" USING btree ("storage_key");--> statement-breakpoint
CREATE UNIQUE INDEX "files_workspace_id_id_key" ON "files" USING btree ("workspace_id","id");--> statement-breakpoint
CREATE INDEX "files_unready_idx" ON "files" USING btree ("created_at") WHERE "files"."ready_at" is null;--> statement-breakpoint
CREATE INDEX "gate_evidence_gate_idx" ON "gate_evidence" USING btree ("gate_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX "gates_project_key_lower_key" ON "gates" USING btree ("project_id",lower("key"));--> statement-breakpoint
CREATE UNIQUE INDEX "gates_workspace_id_id_key" ON "gates" USING btree ("workspace_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "step_marks_step_user_key" ON "step_marks" USING btree ("step_id","user_id") WHERE "step_marks"."step_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "step_marks_feature_user_key" ON "step_marks" USING btree ("feature_id","user_id") WHERE "step_marks"."feature_id" is not null;--> statement-breakpoint
CREATE INDEX "step_marks_build_idx" ON "step_marks" USING btree ("build_id");--> statement-breakpoint
CREATE UNIQUE INDEX "step_notes_step_user_key" ON "step_notes" USING btree ("step_id","user_id");--> statement-breakpoint
CREATE INDEX "step_notes_build_idx" ON "step_notes" USING btree ("build_id");--> statement-breakpoint
CREATE INDEX "step_replies_step_idx" ON "step_replies" USING btree ("step_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX "steps_feature_key_lower_key" ON "steps" USING btree ("feature_id",lower("key"));--> statement-breakpoint
CREATE INDEX "steps_build_idx" ON "steps" USING btree ("build_id");