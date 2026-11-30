-- Generated, then put in order by hand: the unique indexes on (workspace_id, id) of
-- projects, parties and cards must exist before the foreign keys that name those columns.
CREATE TABLE "card_counters" (
	"project_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"last_number" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cards" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"title" text NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"owner_kind" text,
	"owner_id" uuid,
	"column" text NOT NULL,
	"priority" text NOT NULL,
	"rank" text NOT NULL,
	"area" text,
	"waiting_party_id" uuid,
	"waiting_until" date,
	"waiting_note" text,
	"blocked_by" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"by_hand" boolean DEFAULT false NOT NULL,
	"links" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"source_kind" text,
	"source_ref" text,
	"done_at" timestamp with time zone,
	"archived_at" timestamp with time zone,
	"rev" integer DEFAULT 1 NOT NULL,
	"title_by" text NOT NULL,
	"body_by" text NOT NULL,
	"title_draft" text,
	"body_draft" text,
	"created_at" timestamp with time zone NOT NULL,
	"created_by_kind" text NOT NULL,
	"created_by_id" uuid NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by_kind" text NOT NULL,
	"updated_by_id" uuid NOT NULL,
	CONSTRAINT "cards_number_check" CHECK ("cards"."number" > 0),
	CONSTRAINT "cards_rev_check" CHECK ("cards"."rev" > 0),
	CONSTRAINT "cards_column_check" CHECK ("cards"."column" in ('todo', 'doing', 'done')),
	CONSTRAINT "cards_priority_check" CHECK ("cards"."priority" in ('high', 'normal', 'low')),
	CONSTRAINT "cards_owner_check" CHECK (("cards"."owner_kind" is null and "cards"."owner_id" is null) or ("cards"."owner_kind" in ('user', 'agent', 'party') and "cards"."owner_id" is not null)),
	CONSTRAINT "cards_done_check" CHECK (("cards"."column" = 'done') = ("cards"."done_at" is not null)),
	CONSTRAINT "cards_waiting_check" CHECK ("cards"."waiting_party_id" is not null or "cards"."waiting_until" is not null or "cards"."waiting_note" is null),
	CONSTRAINT "cards_title_by_check" CHECK ("cards"."title_by" in ('user', 'outside', 'agent', 'system')),
	CONSTRAINT "cards_body_by_check" CHECK ("cards"."body_by" in ('user', 'outside', 'agent', 'system')),
	CONSTRAINT "cards_drafts_check" CHECK (coalesce("cards"."title_draft", 'assistant') = 'assistant' and coalesce("cards"."body_draft", 'assistant') = 'assistant'),
	CONSTRAINT "cards_rank_check" CHECK ("cards"."rank" ~ '^[0-9A-Za-z]*[1-9A-Za-z]$'),
	CONSTRAINT "cards_created_by_kind_check" CHECK ("cards"."created_by_kind" in ('user', 'agent', 'system')),
	CONSTRAINT "cards_updated_by_kind_check" CHECK ("cards"."updated_by_kind" in ('user', 'agent', 'system'))
);
--> statement-breakpoint
CREATE TABLE "parties" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"created_by_kind" text NOT NULL,
	"created_by_id" uuid NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by_kind" text NOT NULL,
	"updated_by_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "status_lines" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"card_id" uuid NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"text" text NOT NULL,
	"by_kind" text NOT NULL,
	"by_id" uuid NOT NULL,
	"source_kind" text,
	"source_ref" text,
	"draft" text,
	CONSTRAINT "status_lines_by_kind_check" CHECK ("status_lines"."by_kind" in ('user', 'agent', 'party')),
	CONSTRAINT "status_lines_draft_check" CHECK (coalesce("status_lines"."draft", 'assistant') = 'assistant')
);
--> statement-breakpoint
CREATE UNIQUE INDEX "cards_workspace_id_id_key" ON "cards" USING btree ("workspace_id","id");
--> statement-breakpoint
CREATE UNIQUE INDEX "parties_workspace_id_id_key" ON "parties" USING btree ("workspace_id","id");
--> statement-breakpoint
CREATE UNIQUE INDEX "projects_workspace_id_id_key" ON "projects" USING btree ("workspace_id","id");
--> statement-breakpoint
ALTER TABLE "card_counters" ADD CONSTRAINT "card_counters_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "card_counters" ADD CONSTRAINT "card_counters_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "cards" ADD CONSTRAINT "cards_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "cards" ADD CONSTRAINT "cards_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "cards" ADD CONSTRAINT "cards_waiting_party_id_parties_id_fk" FOREIGN KEY ("waiting_party_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "cards" ADD CONSTRAINT "cards_workspace_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "cards" ADD CONSTRAINT "cards_workspace_waiting_party_fk" FOREIGN KEY ("workspace_id","waiting_party_id") REFERENCES "public"."parties"("workspace_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "parties" ADD CONSTRAINT "parties_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "status_lines" ADD CONSTRAINT "status_lines_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "status_lines" ADD CONSTRAINT "status_lines_card_id_cards_id_fk" FOREIGN KEY ("card_id") REFERENCES "public"."cards"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "status_lines" ADD CONSTRAINT "status_lines_workspace_card_fk" FOREIGN KEY ("workspace_id","card_id") REFERENCES "public"."cards"("workspace_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "cards_project_number_key" ON "cards" USING btree ("project_id","number");
--> statement-breakpoint
CREATE INDEX "cards_open_idx" ON "cards" USING btree ("workspace_id","project_id") WHERE "cards"."archived_at" is null and "cards"."done_at" is null;
--> statement-breakpoint
CREATE INDEX "cards_done_idx" ON "cards" USING btree ("project_id","done_at" DESC NULLS LAST) WHERE "cards"."archived_at" is null and "cards"."done_at" is not null;
--> statement-breakpoint
CREATE INDEX "cards_owner_idx" ON "cards" USING btree ("workspace_id","owner_kind","owner_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "parties_workspace_name_lower_key" ON "parties" USING btree ("workspace_id",lower("name"));
--> statement-breakpoint
CREATE INDEX "status_lines_card_at_idx" ON "status_lines" USING btree ("card_id","at" DESC NULLS LAST,"id" DESC NULLS LAST);
