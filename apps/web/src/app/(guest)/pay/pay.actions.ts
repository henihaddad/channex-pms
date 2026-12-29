"use server";

import { redirect } from "next/navigation";
import { asSystem } from "@pms/db";
import { leaveDeposit, payScheduled } from "@pms/jobs";
import { engineDeps } from "@/server/booking-engine";
import { payStep } from "@/server/pay-step";
import { paymentOfLink } from "@/server/payment-link";
import { publicAction } from "@/server/public";
import type { PayStep } from "@/lib/pay-step";

const str = (fd: FormData, k: string): string => String(fd.get(k) ?? "").trim();

/**
 * Pay the amount a link stands for (spec 10 §10.4b, PAY-7), or leave the damage deposit (08 §8.9b).
 * The token is the proof: whoever holds the link may pay, and can see nothing but what the page
 * shows. Sent without a card it only asks what became of the payment they began, so a double click
 * is one payment (§10.4d).
 */
export const payAction = publicAction<[PayStep, FormData], PayStep>(
  "guest_portal",
  async (prev, fd) => {
    const token = str(fd, "token");
    const link = await paymentOfLink(token);
    if (!link) redirect(`/pay/${encodeURIComponent(token)}`);
    const deps = await engineDeps();
    const round = (prev.round ?? 0) + 1;
    const here = `/pay/${encodeURIComponent(token)}`;
    const r = await (link.kind === "deposit" ? leaveDeposit : payScheduled)(
      deps,
      link.orgId,
      link.id,
      {
        paymentMethodToken: str(fd, "cardToken") || null,
        back: str(fd, "back") === "1",
        keepCard: fd.get("keepCard") === "on",
        returnUrl: `${deps.appUrl ?? ""}${here}?back=1`,
      },
      (fn) => asSystem(deps.db, link.orgId, fn),
    );
    // paid, or nothing left to pay: the page says which
    if (r.state === "paid" || r.state === "closed") redirect(here);
    return r.state === "card_needed" ? { round } : payStep(r, round);
  },
);
