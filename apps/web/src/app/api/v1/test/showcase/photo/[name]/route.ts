import { notFound } from "@/server/errors";
import { publicRoute } from "@/server/public";
import { showcasePhoto } from "@/server/showcase/photos";
import { testHooksEnabled } from "@/server/test-hooks";

/** PMS_TEST_HOOKS=1 only: a drawn scene for the sample portfolio's listings. */
export const GET = publicRoute("test_hook", async (req) => {
  if (!testHooksEnabled()) throw notFound();
  const svg = showcasePhoto(new URL(req.url).pathname.split("/").pop() ?? "");
  if (!svg) throw notFound();
  return new Response(svg, {
    headers: { "content-type": "image/svg+xml", "cache-control": "public, max-age=86400" },
  });
});
