/*
 * The assistant's numbers. Each one is a starting point chosen while building; none was measured. They are here and nowhere
 * else.
 */

/** At most this many characters of an item's text are sent; the oldest part goes first. */
export const INPUT_MAX_CHARS = 24_000;

/** The most tokens of answer the server asks the provider for. */
export const OUTPUT_MAX_TOKENS = 2_000;

/** The server stops reading an answer at this many characters, and says it was cut. */
export const OUTPUT_MAX_CHARS = 8_000;

/** A call ends when the provider has sent no new text for this long. */
export const IDLE_TIMEOUT_MS = 60_000;

/** A call ends after this long in all. */
export const TOTAL_TIMEOUT_MS = 5 * 60_000;

/** A save can name a call that ended at most this long before. */
export const DRAFT_USABLE_MS = 24 * 60 * 60_000;

/** A job closes a call that is still `running` this long after it started. */
export const INTERRUPTED_AFTER_MS = 10 * 60_000;

/** At once: calls of one person, and of one workspace. */
export const MAX_RUNNING_PER_PERSON = 2;
export const MAX_RUNNING_PER_WORKSPACE = 5;

/** Connection tests of one workspace in a minute. */
export const MAX_TESTS_PER_MINUTE = 10;

/** A failed test is answered no sooner than this after it started. */
export const FAILED_TEST_FLOOR_MS = 3_000;

/** How long Test connection waits for the list of models. */
export const TEST_TIMEOUT_MS = 20_000;

/** Test connection reads at most this much of the answer, and keeps at most this many names. */
export const TEST_MAX_BYTES = 1024 * 1024;
export const TEST_MAX_MODELS = 200;
export const TEST_MAX_MODEL_NAME = 200;

/** A workspace's cap unless an Owner or Admin sets another, and the install's unless set. */
export const DEFAULT_DAILY_CAP = 100;

/** The most bytes the server reads of one generation's stream; past it the call is refused. */
export const STREAM_MAX_BYTES = 2 * 1024 * 1024;

/** The longest line, and the largest event, of a provider's stream; past either the call is refused. */
export const STREAM_MAX_LINE_BYTES = 64 * 1024;
export const STREAM_MAX_EVENT_BYTES = 64 * 1024;

/** How long the resolver waits for a DNS server, and how many times it asks. */
export const DNS_TIMEOUT_MS = 2_000;
export const DNS_TRIES = 2;
