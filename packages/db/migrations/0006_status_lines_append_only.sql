-- Written by hand. drizzle-kit does not generate triggers.
--
-- A card's status lines are never edited or deleted: a correction is a new
-- line. UPDATE, DELETE and TRUNCATE on "status_lines" are rejected by the database
-- itself, with the SQLSTATE of the event log's trigger.
CREATE FUNCTION "status_lines_append_only"() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Status lines are never changed: % on "status_lines" is not allowed.', TG_OP
    USING ERRCODE = 'TK001';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "status_lines_reject_update_delete"
  BEFORE UPDATE OR DELETE ON "status_lines"
  FOR EACH ROW EXECUTE FUNCTION "status_lines_append_only"();
--> statement-breakpoint
CREATE TRIGGER "status_lines_reject_truncate"
  BEFORE TRUNCATE ON "status_lines"
  FOR EACH STATEMENT EXECUTE FUNCTION "status_lines_append_only"();
