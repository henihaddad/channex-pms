// Shared helpers for the k6 scenarios (spec 13 §13.7 budgets).
import { fail } from "k6";

export const BASE = __ENV.BASE_URL || "http://localhost:3100";
export const ORG = __ENV.ORG_ID || "";
/** The day so many days from now: the seeded calendar begins today, whenever that is. */
export const inDays = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
/** Signed in as in a browser: the pages know a session by its cookie, not by a bearer token. */
export function authHeaders(token) {
  return { headers: { cookie: `pms_at=${token}; pms_org=${ORG}` } };
}
export function login(http, email, password) {
  const r = http.post(`${BASE}/api/v1/auth/login`, JSON.stringify({ email, password }), {
    headers: { "content-type": "application/json" },
  });
  // without a session only refusals would be measured
  const token = r.cookies.pms_at?.[0]?.value;
  if (!token) fail(`no session for ${email}: ${r.status} ${r.body}`);
  return token;
}
