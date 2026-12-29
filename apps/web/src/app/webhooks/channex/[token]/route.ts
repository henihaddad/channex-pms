import { readNotice } from "@pms/core";
import { resolveWebhookToken } from "@pms/db";
import { receiveWebhook } from "@pms/jobs";
import { timingSafeEqualStrings } from "@pms/runtime";
import { container } from "@/server/container";
import { HttpProblem } from "@/server/errors";
import { publicRoute } from "@/server/public";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Container = Awaited<ReturnType<typeof container>>;

/**
 * Channex webhook receiver (spec 05 §5.5): path token + secret header, one durable insert with a
 * dedupe key, 200 in under 100 ms. Processing happens in the worker; a notice is a trigger, never
 * truth, so only which record it is about is kept (HOOK-1..5, spec 13 §13.4).
 */
export const POST = publicRoute("webhook", async (req, params) => {
  const c = await container();
  const at = await sender(c, String(params.token ?? ""), req.headers);
  const body = await req.text();
  const bytes = Buffer.byteLength(body, "utf8");
  const notice = readNotice(body, bytes);
  if (!notice) throw new HttpProblem(400, "bad_request", "Webhook body is not JSON");
  if (notice.kept.truncated)
    c.log.warn({ propertyId: at.propertyId, bytes, event: notice.event }, "webhook.oversize");
  const stored = await receiveWebhook(
    { db: c.db.db, clock: c.clock, crypto: c.crypto },
    at,
    notice,
  );
  return Response.json({ ok: true, duplicate: !stored.fresh });
});

/**
 * Whose property the address and the secret belong to. Channex redelivers on 5xx only (docs: Webhook
 * Collection › repeat logic), so a delivery refused here is lost until the poll catches up: it is
 * logged as an alert.
 */
async function sender(c: Container, token: string, headers: Headers) {
  const found = await resolveWebhookToken(c.db.db, token);
  if (!found) {
    c.log.warn({ token: token.slice(0, 6) }, "webhook.unknown_token");
    throw new HttpProblem(404, "not_found", "Unknown webhook");
  }
  const { orgId, propertyId, secretEnc } = found;
  const expected = secretEnc ? await c.crypto.open(secretEnc) : null;
  if (
    expected &&
    !timingSafeEqualStrings(expected, headers.get("x-channex-webhook-secret") ?? "")
  ) {
    c.log.warn({ propertyId }, "webhook.bad_secret");
    throw new HttpProblem(401, "unauthenticated", "Bad webhook secret");
  }
  return { orgId, propertyId };
}
