import { getTranslations } from "next-intl/server";
import { cardRefusal } from "@pms/core";
import { finishPayment, GuestMoneyError, payByGuest, type TxRunner } from "@pms/jobs";
import { exactMoney } from "@/lib/format";
import { engineDeps } from "./booking-engine";
import type { GuestCtx } from "./guest-session";

/** What the payment page shows after each press of its button. */
export interface PayState {
  state?: "paid" | "action" | "declined" | "waiting" | "nothing" | "problem";
  /** As the guest reads it. */
  amount?: string;
  /** Why it did not work, in their language. */
  reason?: string;
  nextAction?: string;
  /** The try to ask about next time. */
  attemptId?: string;
  /** The answer to a second look, not to a new payment: nobody is sent away again by itself. */
  again?: boolean;
}

/** Why a card was refused, in words its holder can act on. */
export async function refusalWords(reason: string): Promise<string> {
  const t = await getTranslations("refusal");
  return t(cardRefusal(reason));
}

const isId = (v: string): boolean => /^[0-9a-f-]{36}$/i.test(v);

/** One press of the button on the guest's payment page (spec 10 §10.4d). */
export async function takePayment(
  ctx: Pick<GuestCtx, "orgId" | "bookingId" | "locale">,
  fd: FormData,
  run: TxRunner,
): Promise<PayState> {
  const deps = await engineDeps();
  const { orgId, bookingId, locale } = ctx;
  const attemptId = String(fd.get("attemptId") ?? "");
  const purpose = fd.get("purpose") === "deposit" ? "deposit" : "stay";
  const again = isId(attemptId);
  try {
    const r = again
      ? await finishPayment(deps, orgId, { bookingId, attemptId }, run)
      : await payByGuest(
          deps,
          orgId,
          {
            bookingId,
            purpose,
            all: fd.get("what") === "all",
            token: String(fd.get("cardToken") ?? ""),
            keepCard: fd.get("keepCard") === "on",
            returnUrl: `${deps.appUrl ?? ""}/guest/pay?for=${purpose}`,
          },
          run,
        );
    if (r.state === "paid")
      return { state: r.state, amount: exactMoney(r.amountMinor, r.currency, locale) };
    if (r.state === "declined") return { state: r.state, reason: await refusalWords(r.reason) };
    return { ...r, again };
  } catch (e) {
    // the page had grown old: it is drawn anew with this answer, and says what is possible now
    if (e instanceof GuestMoneyError) return { state: "problem" };
    throw e;
  }
}
