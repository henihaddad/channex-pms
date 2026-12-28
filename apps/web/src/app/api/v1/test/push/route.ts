import { notFound } from "@/server/errors";
import { publicRoute } from "@/server/public";
import { sentPushes, testHooksEnabled } from "@/server/test-hooks";

/** PMS_TEST_HOOKS=1 only: what would have gone to one browser, still sealed for it. */
export const GET = publicRoute("test_hook", async (req) => {
  if (!testHooksEnabled()) throw notFound();
  const to = new URL(req.url).searchParams.get("to");
  return Response.json({ pushes: sentPushes.filter((p) => p.endpoint === to) });
});
