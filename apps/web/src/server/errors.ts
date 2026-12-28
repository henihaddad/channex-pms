/** RFC 9457 problem details. Every denial carries a stable code and, for 403s, the missing permission (RBAC-7). */
export class HttpProblem extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly title: string,
    readonly detail?: string,
    readonly extras: Record<string, unknown> = {},
  ) {
    super(detail ?? title);
    this.name = "HttpProblem";
  }

  toResponse(requestId?: string): Response {
    return Response.json(
      {
        type: `https://channex-pms.dev/problems/${this.code}`,
        title: this.title,
        status: this.status,
        detail: this.detail,
        code: this.code,
        requestId,
        ...this.extras,
      },
      { status: this.status, headers: { "content-type": "application/problem+json" } },
    );
  }
}

/**
 * A no with its reason in the words of the person who asked. An action that declares `refused`
 * shows it where they stand; everywhere else it is a problem like the others.
 */
export class Refusal extends HttpProblem {
  constructor(
    status: number,
    code: string,
    readonly words: string,
  ) {
    super(status, code, words, words);
    this.name = "Refusal";
  }
}

export const unauthorized = () => new HttpProblem(401, "unauthenticated", "Sign in required");
export const forbidden = (missing: string, reason: string) =>
  new HttpProblem(403, "forbidden", "Permission denied", `Missing permission ${missing}`, {
    missing,
    reason,
  });
export const stepUpRequired = (permission: string) =>
  new HttpProblem(
    403,
    "step_up_required",
    "Re-authentication required",
    `${permission} requires recent authentication`,
    { permission },
  );
export const badRequest = (detail: string, issues?: unknown) =>
  new HttpProblem(400, "bad_request", "Invalid input", detail, issues ? { issues } : {});
export const notFound = () => new HttpProblem(404, "not_found", "Not found");

/** Whether Postgres refused a value for its form, however deep the driver hides what it said. */
function refusedBy(e: unknown, is: (code: unknown, said: string) => boolean): boolean {
  let x = e;
  for (let depth = 0; x instanceof Error && depth < 4; depth++, x = x.cause)
    if (is((x as Error & { code?: unknown }).code, x.message)) return true;
  return false;
}

/**
 * Postgres refused a value that is not an id (22P02): somebody opened a mistyped or cut-off
 * address. That is "not found", never a crash.
 */
export const isMalformedId = (e: unknown): boolean =>
  refusedBy(e, (code, said) => code === "22P02" && said.includes("type uuid"));

/** The same for a day that is none ("2027-13-40"): 22007, 22008. */
export const isMalformedDate = (e: unknown): boolean =>
  refusedBy(e, (code) => code === "22007" || code === "22008");
