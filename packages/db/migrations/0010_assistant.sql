CREATE TABLE "assistant_calls" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"feature" text NOT NULL,
	"subject_type" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"locale" text,
	"provider" text NOT NULL,
	"host" text NOT NULL,
	"model" text NOT NULL,
	"via_install" boolean NOT NULL,
	"started_by" uuid NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"outcome" text NOT NULL,
	"input_tokens" integer,
	"output_tokens" integer,
	"truncated" boolean DEFAULT false NOT NULL,
	"input_cut" boolean DEFAULT false NOT NULL,
	CONSTRAINT "assistant_calls_outcome_check" CHECK ("assistant_calls"."outcome" in ('running', 'ok', 'stopped', 'refused', 'timed_out', 'interrupted')),
	CONSTRAINT "assistant_calls_ended_check" CHECK (("assistant_calls"."outcome" = 'running') = ("assistant_calls"."ended_at" is null))
);
--> statement-breakpoint
CREATE TABLE "assistant_install_usage" (
	"day" date PRIMARY KEY NOT NULL,
	"calls" integer NOT NULL,
	CONSTRAINT "assistant_install_usage_calls_check" CHECK ("assistant_install_usage"."calls" >= 0)
);
--> statement-breakpoint
CREATE TABLE "assistant_settings" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"source" text DEFAULT 'install' NOT NULL,
	"provider" text,
	"base_url" text,
	"model" text,
	"api_key" text,
	"on_for_host" text,
	"daily_cap" integer DEFAULT 100 NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"created_by_kind" text NOT NULL,
	"created_by_id" uuid NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by_kind" text NOT NULL,
	"updated_by_id" uuid NOT NULL,
	CONSTRAINT "assistant_settings_source_check" CHECK ("assistant_settings"."source" in ('install', 'own')),
	CONSTRAINT "assistant_settings_provider_check" CHECK ("assistant_settings"."provider" is null or "assistant_settings"."provider" in ('anthropic', 'openai-compatible')),
	CONSTRAINT "assistant_settings_daily_cap_check" CHECK ("assistant_settings"."daily_cap" between 1 and 10000)
);
--> statement-breakpoint
ALTER TABLE "assistant_calls" ADD CONSTRAINT "assistant_calls_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_calls" ADD CONSTRAINT "assistant_calls_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_calls" ADD CONSTRAINT "assistant_calls_started_by_user_id_fk" FOREIGN KEY ("started_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_settings" ADD CONSTRAINT "assistant_settings_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assistant_calls_workspace_started_idx" ON "assistant_calls" USING btree ("workspace_id","started_at");--> statement-breakpoint
CREATE INDEX "assistant_calls_running_idx" ON "assistant_calls" USING btree ("started_at") WHERE "assistant_calls"."outcome" = 'running';