/**
 * Where the server writes what it has to say. The process entry passes the console;
 * tests pass a logger that keeps the lines.
 */
export interface Logger {
  info(line: string): void;
  warn(line: string): void;
  error(line: string, error?: unknown): void;
}

export const consoleLogger: Logger = {
  info: (line) => console.log(line),
  warn: (line) => console.warn(line),
  error: (line, error) => {
    if (error === undefined) console.error(line);
    else console.error(line, error);
  },
};

/** A logger that says nothing. */
export const silentLogger: Logger = { info() {}, warn() {}, error() {} };

/** A logger that keeps what it is told, for tests. */
export function memoryLogger(): Logger & { lines: string[] } {
  const lines: string[] = [];
  return {
    lines,
    info: (line) => void lines.push(line),
    warn: (line) => void lines.push(line),
    error: (line, error) =>
      void lines.push(error instanceof Error ? `${line} ${error.message}` : line),
  };
}

/** The SQLSTATE or other code an error carries, on itself or on its cause. */
function codeOf(error: unknown, depth = 0): string | null {
  if (typeof error !== 'object' || error === null || depth > 5) return null;
  const { code, cause } = error as { code?: unknown; cause?: unknown };
  if (typeof code === 'string' || typeof code === 'number') return String(code);
  return codeOf(cause, depth + 1);
}

/**
 * True for an error of a database query, or one caused by it. Drizzle's error puts the
 * query and its parameters in its message, and a driver's message can quote a value
 * (Postgres: `invalid input syntax for type uuid: "…"`). A parameter can be a token's
 * hash, an email address or any text a person typed.
 */
function isQueryError(error: unknown, depth = 0): boolean {
  if (typeof error !== 'object' || error === null || depth > 5) return false;
  const fields = error as {
    params?: unknown;
    query?: unknown;
    severity?: unknown;
    cause?: unknown;
  };
  if ('params' in fields && 'query' in fields) return true;
  if (typeof fields.severity === 'string' && codeOf(error) !== null) return true;
  if (error instanceof Error && /^Failed query:|\nparams:/.test(error.message)) return true;
  return isQueryError(fields.cause, depth + 1);
}

/**
 * What may be logged of an error. An error of a database query is logged by its name
 * and code only, with a fixed sentence and no stack, so that no parameter of the query
 * and no value the database quotes reaches a log. Any other error is logged as it is.
 */
export function safeError(error: unknown): unknown {
  if (!isQueryError(error)) return error;
  const name = error instanceof Error ? error.name : 'Error';
  const code = codeOf(error);
  const safe = new Error(
    code === null ? 'A database query failed.' : `A database query failed with code ${code}.`,
  );
  safe.name = name;
  safe.stack = `${name}: ${safe.message}`;
  return safe;
}
