-- Written by hand. drizzle-kit does not generate triggers.
--
-- A gate's evidence is appended, never edited. UPDATE, DELETE and TRUNCATE on
-- "gate_evidence" are rejected by the database itself, with the SQLSTATE of the event
-- log's trigger.
CREATE FUNCTION "gate_evidence_append_only"() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Gate evidence is never changed: % on "gate_evidence" is not allowed.', TG_OP
    USING ERRCODE = 'TK001';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "gate_evidence_reject_update_delete"
  BEFORE UPDATE OR DELETE ON "gate_evidence"
  FOR EACH ROW EXECUTE FUNCTION "gate_evidence_append_only"();
--> statement-breakpoint
CREATE TRIGGER "gate_evidence_reject_truncate"
  BEFORE TRUNCATE ON "gate_evidence"
  FOR EACH STATEMENT EXECUTE FUNCTION "gate_evidence_append_only"();
