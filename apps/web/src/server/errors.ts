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

/**
 * Postgres refused a value that is not an id (22P02): somebody opened a mistyped or cut-off
 * address. That is "not found", never a crash.
 */
export function isMalformedId(e: unknown): boolean {
  let x = e;
  for (let depth = 0; x instanceof Error && depth < 4; depth++, x = x.cause)
    if ((x as Error & { code?: unknown }).code === "22P02" && x.message.includes("type uuid"))
      return true;
  return false;
}
