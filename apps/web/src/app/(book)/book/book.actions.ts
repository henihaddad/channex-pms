"use server";

import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { asSystem } from "@pms/db";
import { confirmBooking, createHold, EngineError, saveHoldGuest } from "@pms/jobs";
import { engineDeps, orgForHold, orgForProperty } from "@/server/booking-engine";
import { enterGuestPortal } from "@/server/guest-session";
import { payStep } from "@/server/pay-step";
import { publicAction } from "@/server/public";
import { currentLocale } from "@/server/session";
import type { PayStep } from "@/lib/pay-step";

const str = (fd: FormData, k: string): string => String(fd.get(k) ?? "").trim();

/** Step 3 → 4: hold the room (BE-5) and go to checkout. */
export const holdAction = publicAction<[FormData], void>("booking_engine", async (fd) => {
  const propertyId = str(fd, "propertyId");
  const orgId = await orgForProperty(propertyId);
  // its page says that there is nothing to book here
  if (!orgId) redirect(`/book/${encodeURIComponent(propertyId)}`);
  const deps = await engineDeps();
  const locale = await currentLocale();
  // the booking card sends its radio choice as "roomTypeId:ratePlanId"
  const [pickedRoomType, pickedRatePlan] = str(fd, "offer").split(":");
  let holdId: string;
  try {
    holdId = (
      await asSystem(deps.db, orgId, (tx) =>
        createHold(deps, tx, orgId, {
          propertyId,
          roomTypeId: pickedRoomType || str(fd, "roomTypeId"),
          ratePlanId: pickedRatePlan || str(fd, "ratePlanId"),
          arrivalDate: str(fd, "arrival"),
          departureDate: str(fd, "departure"),
          adults: Number(str(fd, "adults") || 2),
          children: Number(str(fd, "children") || 0),
          childAges: [],
          pets: Math.max(0, Number(str(fd, "pets") || 0) || 0),
          extras: fd.getAll("extra").map((id) => ({ id: String(id), quantity: 1 })),
          promoCode: str(fd, "promo") || null,
          locale,
        }),
      )
    ).holdId;
  } catch (e) {
    if (e instanceof EngineError) {
      const back = new URLSearchParams({ error: e.code });
      for (const k of ["arrival", "departure", "adults", "children", "pets", "promo", "embed"])
        if (str(fd, k)) back.set(k, str(fd, k));
      redirect(`/book/${propertyId}?${back.toString()}`);
    }
    throw e;
  }
  redirect(`/book/${propertyId}/checkout/${holdId}${fd.get("embed") ? "?embed=1" : ""}`);
});

export interface ConfirmState extends PayStep {
  /** A translated sentence; the engine's code never reaches the guest. */
  error?: string;
  /** The room has gone: there is nothing left to pay for here. */
  over?: boolean;
  /** And other nights would not help: the host does not want this guest back (spec 08 GST-5). */
  refused?: boolean;
  /** What the guest typed, so a retry after a decline does not start from an empty form (§10.4). */
  guest?: TypedGuest | undefined;
}
interface TypedGuest {
  name: string;
  surname: string;
  email: string;
  phone: string | null;
  requests: string;
  consent: boolean;
}

/** Who is staying, as typed; nothing when the form only carries on with a payment. */
const typedGuest = (fd: FormData): TypedGuest | undefined =>
  str(fd, "firstName")
    ? {
        name: str(fd, "firstName"),
        surname: str(fd, "lastName"),
        email: str(fd, "email"),
        phone: str(fd, "phone") || null,
        requests: str(fd, "requests"),
        consent: fd.get("consent") === "on",
      }
    : undefined;

/** `book.errors.<code>` when there is one, the "you haven't been charged" sentence otherwise. */
async function problem(code: string): Promise<Pick<ConfirmState, "error" | "over" | "refused">> {
  const t = await getTranslations("book.errors");
  const refused = code === "not_taken";
  return {
    error: t.has(code) ? t(code) : t("generic"),
    over: code === "hold_gone" || code === "paid_back" || refused,
    refused,
  };
}

/**
 * Steps 4 → 6: guest details, payment through the provider, one booking however often it is sent
 * (BE-6). Sent without a card it only asks what became of the payment they began.
 */
export const confirmAction = publicAction<[ConfirmState, FormData], ConfirmState>(
  "booking_engine",
  async (prev, fd) => {
    const round = (prev.round ?? 0) + 1;
    const holdId = str(fd, "holdId");
    const orgId = await orgForHold(holdId);
    if (!orgId) return { round, ...(await problem("hold_gone")) };
    const deps = await engineDeps();
    // what they typed earlier stays while they are with their bank
    const typed = typedGuest(fd);
    const guest = typed ?? prev.guest;
    // the language they booked in is the one we write to them in
    const language = await currentLocale();
    try {
      if (typed) {
        const { consent, requests, ...who } = typed;
        const taken = await asSystem(deps.db, orgId, (tx) =>
          saveHoldGuest(
            deps,
            tx,
            orgId,
            holdId,
            { ...who, language, requests: requests || null },
            consent,
          ),
        );
        if (!taken) return { round, ...(await problem("not_taken")) };
      }
      const r = await confirmBooking(
        deps,
        orgId,
        {
          holdId,
          paymentMethodToken: str(fd, "cardToken") || null,
          back: str(fd, "back") === "1",
        },
        (fn) => asSystem(deps.db, orgId, fn),
      );
      if (r.state !== "confirmed") return { ...(await payStep(r, round)), guest };
      // the guest who just booked is let into their own page; the same link is in their mail
      if (r.portalToken) await enterGuestPortal(r.portalToken);
      redirect(
        `/book/confirmed/${r.bookingId}?ref=${encodeURIComponent(r.reference)}${fd.get("embed") ? "&embed=1" : ""}`,
      );
    } catch (e) {
      if (e instanceof EngineError) return { round, ...(await problem(e.code)), guest };
      throw e;
    }
  },
);
