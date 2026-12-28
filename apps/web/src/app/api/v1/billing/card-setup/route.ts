import { startCardSetup } from "@pms/jobs";
import { container } from "@/server/container";
import { withPermission } from "@/server/with-permission";
import { baseUrl } from "@pms/core";

/**
 * Start setting a card up: the client secret for a hosted card field at the desk (Stripe), or
 * the hosted page to send the host to and back from (Whop, ADR-0014).
 */
export const POST = withPermission.route(
  "billing:manage",
  {
    scope: "organization",
    subject: () => ({ kind: "subscription", id: "current" }),
    input: () => ({}),
  },
  async (ctx) => {
    const c = await container();
    const deps = {
      db: c.db.db,
      clock: c.clock,
      crypto: c.crypto,
      log: c.log,
      mailer: c.mailer,
      billing: c.billing,
    };
    const returnUrl = `${baseUrl(c.config.NEXT_PUBLIC_APP_URL)}/settings/billing?card=saved`;
    return Response.json(await startCardSetup(deps, ctx.orgId, (fn) => fn(ctx.tx), { returnUrl }));
  },
);
