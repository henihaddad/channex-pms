import type { CalendarProblem } from "@pms/core";
import { container } from "@/server/container";
import { notFound } from "@/server/errors";
import { publicRoute } from "@/server/public";
import { testHooksEnabled } from "@/server/test-hooks";

/**
 * PMS_TEST_HOOKS=1 only: what another site's calendar answers from now on, as the iCal text
 * that site would send, or a problem. The next reading sees it (`drain` with `calendarsNow`).
 */
export const POST = publicRoute("test_hook", async (req) => {
  if (!testHooksEnabled()) throw notFound();
  const { fakeCalendars } = await container();
  if (!fakeCalendars) throw notFound();
  const body = (await req.json()) as { url: string; text?: string; problem?: CalendarProblem };
  fakeCalendars.set(body.url, body.problem ? { problem: body.problem } : (body.text ?? ""));
  return Response.json({ set: body.url }, { status: 201 });
});
