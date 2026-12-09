-- Every project has one install of the `manual` connector, named `manual`, and every
-- workspace one for the Signals that have no project. A project or workspace
-- made from now on gets it with its creation; this makes it for the ones made before.
-- The system writes them, so no event is appended, as for the install made with a project.
INSERT INTO "connector_installs" (
  "id", "workspace_id", "project_id", "connector", "name", "settings", "schedule",
  "created_at", "created_by_kind", "created_by_id", "updated_at", "updated_by_kind", "updated_by_id"
)
SELECT gen_random_uuid(), p."workspace_id", p."id", 'manual', 'manual', '{}'::jsonb, 'none',
  now(), 'system', '00000000-0000-0000-0000-000000000000', now(), 'system', '00000000-0000-0000-0000-000000000000'
FROM "projects" p;
--> statement-breakpoint
INSERT INTO "connector_installs" (
  "id", "workspace_id", "project_id", "connector", "name", "settings", "schedule",
  "created_at", "created_by_kind", "created_by_id", "updated_at", "updated_by_kind", "updated_by_id"
)
SELECT gen_random_uuid(), w."id", NULL, 'manual', 'manual', '{}'::jsonb, 'none',
  now(), 'system', '00000000-0000-0000-0000-000000000000', now(), 'system', '00000000-0000-0000-0000-000000000000'
FROM "workspaces" w;
