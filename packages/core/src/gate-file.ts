import type { GatePassValue } from '@turnkeel/protocol';

/*
 * The parser of gate files moved to `@turnkeel/protocol` (gate-file-parse.ts), so the CLI
 * can read back a file before it writes it (from the review). It is
 * re-exported here, with the rules of R34 that only the server applies.
 */
export {
  GATE_BODY_MAX,
  GATE_FIELD_MAX,
  GATE_TITLE_MAX,
  parseGateFiles,
  type GateFileProblem,
  type GateFilesResult,
  type ParsedGate,
} from '@turnkeel/protocol';

/**
 * R34: whether a change of a gate's `pass`, or its removal, waits for a person. A `pass`
 * that moves away from `human` or away from `check`, and the removal of a gate whose
 * `pass` is `human` or `check`, is held: an agent may not pass either kind of gate, so a
 * sync, which arrives with an agent token, may not take either out of its way. A change of
 * the check itself on a gate that stays `pass: check` is held too; the
 * server compares the two checks (`holdsCheckChange`).
 */
export function weakensGate(before: GatePassValue, after: GatePassValue | 'removed'): boolean {
  return (before === 'human' || before === 'check') && after !== before;
}

/**
 * R34: whether a sync's new check of a gate waits for a person: on a gate whose `pass`
 * is `check` before and after, any change of its connector, check name, install or
 * params. A gate that moves to `check` from `agent` takes its check at once, since an
 * agent could pass it before.
 */
export function holdsCheckChange(
  before: GatePassValue,
  after: GatePassValue,
  checkChanged: boolean,
): boolean {
  return before === 'check' && after === 'check' && checkChanged;
}
