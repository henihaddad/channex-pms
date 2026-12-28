import { DrizzleQueryError } from "drizzle-orm/errors";

/** What the drivers hang on an error beside its message: the values, and the row they were in. */
interface Values {
  params?: unknown;
  detail?: unknown;
  where?: unknown;
}

/**
 * Runs something on the database, and takes everybody's data out of the error when it fails.
 *
 * The query builder writes the values of a statement into the error's own text ("params: …"), and
 * Postgres adds the row it refused ("Key (email)=(…) already exists"). An error's text ends up in
 * logs, where no personal data may be (PRIV-2, spec 13 §13.4). What finds the fault stays: what the
 * database said, its code, the constraint, and the statement with its placeholders. Errors of our
 * own pass through as they are.
 */
export async function withoutValues<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    for (let x = e, depth = 0; x instanceof Error && depth < 5; x = x.cause, depth += 1)
      if (x instanceof DrizzleQueryError || "severity" in x) empty(x);
    throw e;
  }
}

function empty(e: Error & Values): void {
  if (e instanceof DrizzleQueryError) {
    // the stack starts with the text the error was made with, so it is read before that changes
    const { message: before, stack } = e;
    const said = e.cause instanceof Error ? `${e.cause.message}: ` : "";
    e.message = `${said}${e.query}`;
    e.stack = stack?.includes(before)
      ? stack.replace(before, () => e.message)
      : `${e.name}: ${e.message}`;
  }
  delete e.params;
  delete e.detail;
  delete e.where;
}
