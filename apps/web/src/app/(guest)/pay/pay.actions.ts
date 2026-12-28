"use server";

import { redirect } from "next/navigation";
import { asSystem } from "@pms/db";
import { payScheduled } from "@pms/jobs";
import { engineDeps } from "@/server/booking-engine";
import { paymentOfLink } from "@/server/payment-link";
import { publicAction } from "@/server/public";

const str = (fd: FormData, k: string): string => String(fd.get(k) ?? "").trim();

export interface PayState {
  declined?: string;
  requiresAction?: string;
  idempotencyKey?: string;
}

/**
 * Pay the amount a link stands for (spec 10 §10.4b, PAY-7). The token is the proof: whoever
 * holds the link may pay, and can see nothing but what the page shows. One key per press, so a
 * double click is one payment; a declined card gets a fresh one.
 */
export const payAction = publicAction<[PayState, FormData], PayState>(
  "guest_portal",
  async (_prev, fd) => {
    const token = str(fd, "token");
    const link = await paymentOfLink(token);
    if (!link) redirect(`/pay/${encodeURIComponent(token)}`);
    const deps = await engineDeps();
    const idempotencyKey = str(fd, "idempotencyKey");
    const here = `/pay/${encodeURIComponent(token)}`;
    const r = await payScheduled(
      deps,
      link.orgId,
      link.id,
      {
        idempotencyKey,
        paymentMethodToken: str(fd, "cardToken") || null,
        keepCard: fd.get("keepCard") === "on",
        returnUrl: `${deps.appUrl ?? ""}${here}?back=1`,
      },
      (fn) => asSystem(deps.db, link.orgId, fn),
    );
    if (r.state === "declined")
      return { declined: r.reason, idempotencyKey: deps.crypto.randomToken(8) };
    if (r.state === "requires_action") return { requiresAction: r.nextAction, idempotencyKey };
    // paid, or nothing left to pay: the page says which
    redirect(here);
  },
);
