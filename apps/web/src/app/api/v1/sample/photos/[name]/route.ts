import { notFound } from "@/server/errors";
import { publicRoute } from "@/server/public";
import { showcasePhoto } from "@/server/showcase/photos";

/** A drawn scene, for the places of a sample company: the same for everybody, and about nobody. */
export const GET = publicRoute("catalogue", async (_req, { name }) => {
  const svg = showcasePhoto(String(name));
  if (!svg) throw notFound();
  return new Response(svg, {
    headers: { "content-type": "image/svg+xml", "cache-control": "public, max-age=86400" },
  });
});
