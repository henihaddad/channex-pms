import { notFound } from "@/server/errors";
import { publicRoute } from "@/server/public";
import { showcaseStep, type ShowcaseStep } from "@/server/showcase/steps";
import { testHooksEnabled } from "@/server/test-hooks";

/**
 * PMS_TEST_HOOKS=1 only: fills an organization with a lived-in sample portfolio (ten places,
 * thirteen months of stays, conversations, reviews, owners, crews), for screenshots, demos and
 * end-to-end tests. `pnpm sample` walks through the steps (docs/install.md).
 */
export const POST = publicRoute("test_hook", async (req) => {
  if (!testHooksEnabled()) throw notFound();
  const body = (await req.json()) as ShowcaseStep;
  return Response.json(await showcaseStep(body, new URL(req.url).origin), { status: 201 });
});
