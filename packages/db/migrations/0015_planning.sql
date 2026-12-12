CREATE TABLE "checklist_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"card_id" uuid NOT NULL,
	"text" text NOT NULL,
	"rank" text NOT NULL,
	"done" boolean DEFAULT false NOT NULL,
	"done_by_kind" text,
	"done_by_id" uuid,
	"done_at" timestamp with time zone,
	"text_by" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"created_by_kind" text NOT NULL,
	"created_by_id" uuid NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by_kind" text NOT NULL,
	"updated_by_id" uuid NOT NULL,
	CONSTRAINT "checklist_items_done_check" CHECK (("checklist_items"."done" and "checklist_items"."done_at" is not null and "checklist_items"."done_by_id" is not null) or (not "checklist_items"."done" and "checklist_items"."done_at" is null and "checklist_items"."done_by_id" is null)),
	CONSTRAINT "checklist_items_rank_check" CHECK ("checklist_items"."rank" ~ '^[0-9A-Za-z]*[1-9A-Za-z]$'),
	CONSTRAINT "checklist_items_text_by_check" CHECK ("checklist_items"."text_by" in ('user', 'outside', 'agent', 'system'))
);
--> statement-breakpoint
CREATE TABLE "labels" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"colour" text NOT NULL,
	"removed_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"created_by_kind" text NOT NULL,
	"created_by_id" uuid NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by_kind" text NOT NULL,
	"updated_by_id" uuid NOT NULL,
	CONSTRAINT "labels_colour_check" CHECK ("labels"."colour" in ('blue', 'violet', 'pink', 'green', 'plum', 'slate'))
);
--> statement-breakpoint
CREATE TABLE "milestones" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"on" date NOT NULL,
	"description" text,
	"removed_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"created_by_kind" text NOT NULL,
	"created_by_id" uuid NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by_kind" text NOT NULL,
	"updated_by_id" uuid NOT NULL,
	CONSTRAINT "milestones_key_check" CHECK ("milestones"."key" ~ '^[a-z0-9]+(-[a-z0-9]+)*$')
);
--> statement-breakpoint
CREATE TABLE "recurrence_rules" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"template" jsonb NOT NULL,
	"every" integer NOT NULL,
	"unit" text NOT NULL,
	"weekdays" integer[] DEFAULT '{}'::integer[] NOT NULL,
	"month_day" integer,
	"starts_on" date NOT NULL,
	"due_after_days" integer DEFAULT 0 NOT NULL,
	"next_on" date,
	"last_card_id" uuid,
	"paused_at" timestamp with time zone,
	"removed_at" timestamp with time zone,
	"text_by" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"created_by_kind" text NOT NULL,
	"created_by_id" uuid NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by_kind" text NOT NULL,
	"updated_by_id" uuid NOT NULL,
	CONSTRAINT "recurrence_rules_unit_check" CHECK ("recurrence_rules"."unit" in ('day', 'week', 'month')),
	CONSTRAINT "recurrence_rules_every_check" CHECK (("recurrence_rules"."unit" = 'day' and "recurrence_rules"."every" between 1 and 365) or ("recurrence_rules"."unit" = 'week' and "recurrence_rules"."every" between 1 and 52) or ("recurrence_rules"."unit" = 'month' and "recurrence_rules"."every" between 1 and 12)),
	CONSTRAINT "recurrence_rules_due_after_check" CHECK ("recurrence_rules"."due_after_days" between 0 and 365),
	CONSTRAINT "recurrence_rules_text_by_check" CHECK ("recurrence_rules"."text_by" in ('user', 'outside'))
);
--> statement-breakpoint
CREATE TABLE "saved_views" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"shared" boolean DEFAULT false NOT NULL,
	"view" text NOT NULL,
	"query" jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"created_by_kind" text NOT NULL,
	"created_by_id" uuid NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by_kind" text NOT NULL,
	"updated_by_id" uuid NOT NULL,
	CONSTRAINT "saved_views_view_check" CHECK ("saved_views"."view" in ('lanes', 'calendar', 'timeline', 'gantt'))
);
--> statement-breakpoint
CREATE TABLE "time_entries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"card_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"on" date NOT NULL,
	"minutes" integer NOT NULL,
	"note" text,
	"created_at" timestamp with time zone NOT NULL,
	"created_by_kind" text NOT NULL,
	"created_by_id" uuid NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by_kind" text NOT NULL,
	"updated_by_id" uuid NOT NULL,
	CONSTRAINT "time_entries_minutes_check" CHECK ("time_entries"."minutes" between 1 and 1440),
	CONSTRAINT "time_entries_created_by_kind_check" CHECK ("time_entries"."created_by_kind" = 'user')
);
--> statement-breakpoint
ALTER TABLE "agent_tokens" DROP CONSTRAINT "agent_tokens_scopes_known_check";--> statement-breakpoint
ALTER TABLE "builds" ADD COLUMN "milestone_id" uuid;--> statement-breakpoint
ALTER TABLE "cards" ADD COLUMN "due_on" date;--> statement-breakpoint
ALTER TABLE "cards" ADD COLUMN "start_on" date;--> statement-breakpoint
ALTER TABLE "cards" ADD COLUMN "milestone_id" uuid;--> statement-breakpoint
ALTER TABLE "cards" ADD COLUMN "label_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;--> statement-breakpoint
ALTER TABLE "cards" ADD COLUMN "recurrence_id" uuid;--> statement-breakpoint
ALTER TABLE "gates" ADD COLUMN "milestone_id" uuid;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "launch_milestone_id" uuid;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "time_zone" text DEFAULT 'UTC' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "cards_workspace_project_id_key" ON "cards" USING btree ("workspace_id","project_id","id");--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "planning" jsonb DEFAULT '{"recurring": true, "timeTracking": true, "gantt": true}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "checklist_items" ADD CONSTRAINT "checklist_items_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checklist_items" ADD CONSTRAINT "checklist_items_card_id_cards_id_fk" FOREIGN KEY ("card_id") REFERENCES "public"."cards"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checklist_items" ADD CONSTRAINT "checklist_items_workspace_card_fk" FOREIGN KEY ("workspace_id","card_id") REFERENCES "public"."cards"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "labels" ADD CONSTRAINT "labels_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "labels" ADD CONSTRAINT "labels_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "labels" ADD CONSTRAINT "labels_workspace_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "milestones" ADD CONSTRAINT "milestones_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "milestones" ADD CONSTRAINT "milestones_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "milestones" ADD CONSTRAINT "milestones_workspace_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recurrence_rules" ADD CONSTRAINT "recurrence_rules_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recurrence_rules" ADD CONSTRAINT "recurrence_rules_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recurrence_rules" ADD CONSTRAINT "recurrence_rules_workspace_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_views" ADD CONSTRAINT "saved_views_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_views" ADD CONSTRAINT "saved_views_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_views" ADD CONSTRAINT "saved_views_workspace_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "time_entries" ADD CONSTRAINT "time_entries_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "time_entries" ADD CONSTRAINT "time_entries_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "time_entries" ADD CONSTRAINT "time_entries_project_card_fk" FOREIGN KEY ("workspace_id","project_id","card_id") REFERENCES "public"."cards"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "checklist_items_card_idx" ON "checklist_items" USING btree ("card_id");--> statement-breakpoint
CREATE UNIQUE INDEX "labels_project_name_lower_key" ON "labels" USING btree ("project_id",lower("name")) WHERE "labels"."removed_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "labels_workspace_project_id_key" ON "labels" USING btree ("workspace_id","project_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "milestones_project_key_key" ON "milestones" USING btree ("project_id","key") WHERE "milestones"."removed_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "milestones_project_name_lower_key" ON "milestones" USING btree ("project_id",lower("name")) WHERE "milestones"."removed_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "milestones_workspace_project_id_key" ON "milestones" USING btree ("workspace_id","project_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "recurrence_rules_workspace_project_id_key" ON "recurrence_rules" USING btree ("workspace_id","project_id","id");--> statement-breakpoint
CREATE INDEX "recurrence_rules_live_idx" ON "recurrence_rules" USING btree ("workspace_id") WHERE "recurrence_rules"."removed_at" is null and "recurrence_rules"."paused_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "saved_views_owner_name_lower_key" ON "saved_views" USING btree ("project_id","owner_user_id",lower("name"));--> statement-breakpoint
CREATE INDEX "time_entries_card_idx" ON "time_entries" USING btree ("card_id");--> statement-breakpoint
CREATE INDEX "time_entries_project_on_idx" ON "time_entries" USING btree ("project_id","on");--> statement-breakpoint
ALTER TABLE "builds" ADD CONSTRAINT "builds_project_milestone_fk" FOREIGN KEY ("workspace_id","project_id","milestone_id") REFERENCES "public"."milestones"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cards" ADD CONSTRAINT "cards_project_milestone_fk" FOREIGN KEY ("workspace_id","project_id","milestone_id") REFERENCES "public"."milestones"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cards" ADD CONSTRAINT "cards_project_recurrence_fk" FOREIGN KEY ("workspace_id","project_id","recurrence_id") REFERENCES "public"."recurrence_rules"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gates" ADD CONSTRAINT "gates_project_milestone_fk" FOREIGN KEY ("workspace_id","project_id","milestone_id") REFERENCES "public"."milestones"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cards_due_idx" ON "cards" USING btree ("project_id","due_on") WHERE "cards"."due_on" is not null;--> statement-breakpoint
ALTER TABLE "agent_tokens" ADD CONSTRAINT "agent_tokens_scopes_known_check" CHECK ("agent_tokens"."scopes" <@ array['cards:read', 'cards:write', 'planning:write', 'testing:read', 'testing:post', 'testing:reply', 'assets:read', 'assets:propose', 'posts:read', 'posts:write', 'gates:read', 'gates:check', 'gates:sync', 'decisions:read', 'decisions:propose', 'releases:read', 'releases:write', 'inbox:read', 'inbox:write', 'signals:write', 'money:read', 'docs:read', 'docs:sync', 'links:write', 'sessions:write']::text[]);--> statement-breakpoint
ALTER TABLE "cards" ADD CONSTRAINT "cards_label_ids_check" CHECK (cardinality("cards"."label_ids") <= 10);