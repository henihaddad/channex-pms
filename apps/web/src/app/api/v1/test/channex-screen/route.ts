import { notFound } from "@/server/errors";
import { publicRoute } from "@/server/public";

/**
 * Stands in for Channex's embedded channel screen wherever the fake provider stands in for Channex:
 * without a key, and never in production. It says so, instead of an error page in the frame.
 */
const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Channex</title></head>
<body style="font:15px/1.5 system-ui,sans-serif;color:#171412;padding:28px;max-width:56ch">
<h1 data-testid="fake-channex-screen" style="font-size:18px;margin:0 0 8px">Channex's own screen opens here</h1>
<p style="margin:0;color:#5f5a54">Airbnb, and the other channels that ask for their own permission, are connected in it.
This installation has no <code>CHANNEX_API_KEY</code>, so nothing can be connected from here yet.</p>
</body></html>`;

export const GET = publicRoute("test_hook", async () => {
  if (process.env.CHANNEX_API_KEY || process.env.PMS_ENV === "production") throw notFound();
  return new Response(PAGE, { headers: { "content-type": "text/html; charset=utf-8" } });
});
