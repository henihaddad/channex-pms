"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { getTranslations } from "next-intl/server";
import { asSystem } from "@pms/db";
import { linkOpened, PaymentLinkError, payRequest, systemRunner } from "@pms/jobs";
import { engineDeps } from "@/server/booking-engine";
import { payLink } from "@/server/pay-link";
import { publicAction } from "@/server/public";
import { COOKIES } from "@/server/session";
import { baseUrl } from "@pms/core";

const str = (fd: FormData, k: string): string => {
  const v = fd.get(k);
  return typeof v === "string" ? v.trim() : "";
};

/** Problems that the guest can do something about. */
const SAYS = ["card", "too_many", "busy"] as const;

export interface PayState {
  /** A translated sentence; the code never reaches the guest. */
  error?: string;
  declined?: string;
  /** The payment service's next step: an address to go to, or a check in place. */
  requiresAction?: string;
}

/** Pays a link, or reads what came of it when the guest is back from the service's own page. */
export const payLinkAction = publicAction<[PayState, FormData], PayState>(
  "payment_link",
  async (_prev, fd) => {
    const token = str(fd, "link");
    const link = await payLink(token);
    const path = `/pay/${token}`;
    if (link) {
      const deps = await engineDeps();
      try {
        const r = await payRequest(
          deps,
          link.orgId,
          {
            requestId: link.requestId,
            paymentMethodToken: str(fd, "cardToken") || null,
            returnUrl: `${baseUrl(deps.appUrl ?? "")}${path}?paid=1`,
          },
          systemRunner(deps.db, link.orgId),
        );
        if (r.state === "declined") return { declined: r.reason };
        if (r.state === "requires_action") return { requiresAction: r.nextAction };
      } catch (e) {
        const t = await getTranslations("pay.errors");
        if (e instanceof PaymentLinkError)
          return { error: t(SAYS.find((code) => code === e.code) ?? "service") };
        deps.log.warn({ err: e instanceof Error ? e.message : String(e) }, "payments.page.error");
        return { error: t("service") };
      }
    }
    // paid, settled or taken back: the page itself says which
    revalidatePath(path);
    return {};
  },
);

/** "Opened by the guest": a person's browser says so, not a link preview, and not the team's. */
export const linkOpenedAction = publicAction<[string], void>("payment_link", async (token) => {
  const jar = await cookies();
  if (jar.has(COOKIES.access) || jar.has(COOKIES.refresh)) return;
  const link = await payLink(token);
  if (!link) return;
  const deps = await engineDeps();
  await asSystem(deps.db, link.orgId, (tx) => linkOpened(deps, tx, link.orgId, link.requestId));
});
