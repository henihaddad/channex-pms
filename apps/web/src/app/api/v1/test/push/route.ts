import { notFound } from "@/server/errors";
import { publicRoute } from "@/server/public";
import { sentPushes, testHooksEnabled } from "@/server/test-hooks";

/**
 * PMS_TEST_HOOKS=1 only: a push service of our own. A test turns notifications on with an address
 * here, and reads what was posted to it the way a browser would: sealed with the keys it made.
 */
export const POST = publicRoute("test_hook", async (req) => {
  if (!testHooksEnabled()) throw notFound();
  sentPushes.push({
    device: req.nextUrl.searchParams.get("device") ?? "",
    urgency: req.headers.get("urgency"),
    body: Buffer.from(await req.arrayBuffer()).toString("base64url"),
  });
  if (sentPushes.length > 200) sentPushes.shift();
  return new Response(null, { status: 201 });
});

export const GET = publicRoute("test_hook", async (req) => {
  if (!testHooksEnabled()) throw notFound();
  const device = req.nextUrl.searchParams.get("device");
  return Response.json(sentPushes.filter((p) => p.device === device));
});
