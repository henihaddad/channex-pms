/**
 * What an open page asks our own server. A page left open outlives the sign-in it came with: the
 * first refusal renews it, the second one means somebody has to sign in again.
 */
export async function signedIn(send: () => Promise<Response>): Promise<Response> {
  const res = await send();
  if (res.status !== 401) return res;
  await fetch("/api/v1/auth/refresh", { method: "POST" });
  return send();
}

/** The answer went wrong; `status` says how. */
export class Unanswered extends Error {
  constructor(readonly status: number) {
    super(`The server answered ${String(status)}`);
  }
}

export async function ask<T>(
  path: string,
  o: { method?: "GET" | "POST" | "DELETE"; body?: unknown; keepalive?: boolean } = {},
): Promise<T> {
  const res = await signedIn(() =>
    fetch(path, {
      method: o.method ?? (o.body === undefined ? "GET" : "POST"),
      cache: "no-store",
      ...(o.keepalive ? { keepalive: true } : {}),
      ...(o.body === undefined
        ? {}
        : { headers: { "content-type": "application/json" }, body: JSON.stringify(o.body) }),
    }),
  );
  if (!res.ok) throw new Unanswered(res.status);
  return (res.status === 204 ? undefined : await res.json()) as T;
}
