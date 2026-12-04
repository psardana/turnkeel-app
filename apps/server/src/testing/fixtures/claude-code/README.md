# Recorded Claude Code hook events

One file per hook event that `/hooks/claude-code` reads, in the shape Claude Code sends
it (https://code.claude.com/docs/en/hooks.md, checked on 11 Nov 2026): the common fields
(`session_id`, `prompt_id`, `transcript_path`, `cwd`, `permission_mode`, `effort`,
`hook_event_name`) and each event's own. They carry prompts, tool input, tool output and
assistant messages with secrets and instructions in them on purpose: the receiver must
read only the fields it uses and drop the rest before anything is stored or logged.
`session-start.json` is an event the receiver does not read.

Nothing here was recorded from a real session: no hook was installed in any Claude Code
settings to make them.
