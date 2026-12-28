/**
 * What a failed query says about the values it was given. They are names, addresses and tokens as often as
 * not, and an error ends up in a log (PRIV-2). Drizzle puts all of them into its message, its trace and a
 * list of their own, Postgres quotes the row that was in the way.
 */
interface FailedQuery extends Error {
  query?: unknown;
  params?: unknown;
  /** Of Postgres itself. Our own answers have a code and a detail as well, but no severity. */
  severity?: unknown;
  code?: unknown;
  detail?: unknown;
  where?: unknown;
  internalQuery?: unknown;
}

const reword = (err: Error, message: string): void => {
  const before = err.message;
  if (before === message) return;
  err.message = message;
  if (err.stack) err.stack = err.stack.replace(before, () => message);
};

function quiet(err: FailedQuery): void {
  const { code } = err;
  const ofPostgres = typeof err.severity === "string" && typeof code === "string";
  if (typeof err.query === "string" && Array.isArray(err.params)) {
    err.params = [];
    if (!ofPostgres) reword(err, `Failed query: ${err.query}`);
  }
  if (!ofPostgres) return;
  // Key (email)=(ana@example.org) already exists; portal parameter $1 = 'Ana'
  for (const told of ["detail", "where", "internalQuery"] as const)
    if (err[told] !== undefined) err[told] = undefined;
  // class 22, a value that does not fit: invalid input syntax for type date: "Ana"
  if (code.startsWith("22")) {
    const at = err.message.indexOf(': "');
    if (at !== -1) reword(err, err.message.slice(0, at));
  }
}

/**
 * Takes the values out of an error, whichever driver it comes from, and leaves what helps to find the
 * mistake: the statement, the code, the table and the constraint. The error stays the same object, for
 * whoever looks at its code.
 */
export function withoutValues(err: unknown): void {
  let e = err;
  for (let depth = 0; e instanceof Error && depth < 5; depth++) {
    quiet(e);
    e = e.cause;
  }
}
