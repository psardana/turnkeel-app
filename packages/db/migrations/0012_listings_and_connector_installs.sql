CREATE TABLE "connector_installs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid,
	"connector" text NOT NULL,
	"name" text NOT NULL,
	"settings" jsonb NOT NULL,
	"secrets" text,
	"secret_names" text[] DEFAULT ARRAY[]::text[] NOT NULL,
	"schedule" text NOT NULL,
	"state" jsonb,
	"last_run_at" timestamp with time zone,
	"last_ok_at" timestamp with time zone,
	"last_error" text,
	"disabled_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"created_by_kind" text NOT NULL,
	"created_by_id" uuid NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by_kind" text NOT NULL,
	"updated_by_id" uuid NOT NULL,
	CONSTRAINT "connector_installs_schedule_check" CHECK ("connector_installs"."schedule" in ('hourly', 'daily', 'none'))
);
--> statement-breakpoint
CREATE TABLE "listing_rows" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"listing_id" uuid NOT NULL,
	"key" text NOT NULL,
	"n" integer NOT NULL,
	"group_title" text NOT NULL,
	"label" text NOT NULL,
	"value" text NOT NULL,
	"limit" integer,
	"locale" text,
	"where" text,
	"do" text,
	"when" text,
	"link" text,
	"note" text,
	"files" jsonb NOT NULL,
	"file_ids" uuid[] DEFAULT ARRAY[]::uuid[] NOT NULL,
	"done_at" timestamp with time zone,
	"done_by_kind" text,
	"done_by_id" uuid,
	CONSTRAINT "listing_rows_done_check" CHECK (("listing_rows"."done_at" is null) = ("listing_rows"."done_by_id" is null) and ("listing_rows"."done_at" is null) = ("listing_rows"."done_by_kind" is null))
);
--> statement-breakpoint
CREATE TABLE "listings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"key" text NOT NULL,
	"title" text NOT NULL,
	"store" text NOT NULL,
	"intro" text,
	"groups" jsonb NOT NULL,
	"source_file" text NOT NULL,
	"removed_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"created_by_kind" text NOT NULL,
	"created_by_id" uuid NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by_kind" text NOT NULL,
	"updated_by_id" uuid NOT NULL,
	CONSTRAINT "listings_store_check" CHECK ("listings"."store" in ('appstore', 'play', 'chrome', 'firefox', 'social', 'other'))
);
--> statement-breakpoint
ALTER TABLE "connector_installs" ADD CONSTRAINT "connector_installs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connector_installs" ADD CONSTRAINT "connector_installs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listing_rows" ADD CONSTRAINT "listing_rows_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listing_rows" ADD CONSTRAINT "listing_rows_listing_id_listings_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."listings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listings" ADD CONSTRAINT "listings_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listings" ADD CONSTRAINT "listings_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listings" ADD CONSTRAINT "listings_workspace_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "connector_installs_project_name_key" ON "connector_installs" USING btree ("project_id","connector",lower("name")) WHERE "connector_installs"."project_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "connector_installs_workspace_name_key" ON "connector_installs" USING btree ("workspace_id","connector",lower("name")) WHERE "connector_installs"."project_id" is null;--> statement-breakpoint
CREATE INDEX "connector_installs_workspace_idx" ON "connector_installs" USING btree ("workspace_id");--> statement-breakpoint
CREATE UNIQUE INDEX "listing_rows_listing_key_lower_key" ON "listing_rows" USING btree ("listing_id",lower("key"));--> statement-breakpoint
CREATE INDEX "listing_rows_listing_idx" ON "listing_rows" USING btree ("listing_id","n");--> statement-breakpoint
CREATE UNIQUE INDEX "listings_project_key_lower_key" ON "listings" USING btree ("project_id",lower("key"));--> statement-breakpoint
CREATE UNIQUE INDEX "listings_workspace_id_id_key" ON "listings" USING btree ("workspace_id","id");