import { byLink } from "./link";

/**
 * What an open page asks our own server. A page left open outlives the sign-in it came with: the
 * first refusal renews it, the second one means somebody has to sign in again. Behind a link there
 * is nothing to renew: it opens the page, or nothing any more.
 */
export async function signedIn(
  send: (way: Record<string, string>) => Promise<Response>,
): Promise<Response> {
  const way = byLink();
  const res = await send(way);
  if (res.status !== 401 || Object.keys(way).length > 0) return res;
  await fetch("/api/v1/auth/refresh", { method: "POST" });
  return send(way);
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
  const res = await signedIn((way) =>
    fetch(path, {
      method: o.method ?? (o.body === undefined ? "GET" : "POST"),
      cache: "no-store",
      ...(o.keepalive ? { keepalive: true } : {}),
      ...(o.body === undefined
        ? { headers: way }
        : {
            headers: { ...way, "content-type": "application/json" },
            body: JSON.stringify(o.body),
          }),
    }),
  );
  if (!res.ok) throw new Unanswered(res.status);
  return (res.status === 204 ? undefined : await res.json()) as T;
}
