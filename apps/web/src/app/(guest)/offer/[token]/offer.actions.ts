"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { asSystem } from "@pms/db";
import { offerOpened, takeQuote } from "@pms/jobs";
import { engineDeps } from "@/server/booking-engine";
import { offerLink } from "@/server/offer";
import { publicAction } from "@/server/public";
import { COOKIES } from "@/server/session";

/** "Book this stay": to the ordinary checkout, with the nights kept for as long as paying takes. */
export const bookOfferAction = publicAction<[FormData], void>("stay_quote", async (fd) => {
  const token = String(fd.get("offer") ?? "");
  const link = await offerLink(token);
  if (link) {
    const deps = await engineDeps();
    const taken = await asSystem(deps.db, link.orgId, (tx) =>
      takeQuote(deps, tx, link.orgId, link.quoteId),
    );
    if (taken?.standing === "open") redirect(`/book/${taken.propertyId}/checkout/${taken.holdId}`);
  }
  // ended, taken back or gone in the meantime: the page itself says which
  revalidatePath(`/offer/${token}`);
});

/** "Opened by the guest": a person's browser says so, not a link preview, and not the team's. */
export const offerOpenedAction = publicAction<[string], void>("stay_quote", async (token) => {
  const jar = await cookies();
  if (jar.has(COOKIES.access) || jar.has(COOKIES.refresh)) return;
  const link = await offerLink(token);
  if (!link) return;
  const deps = await engineDeps();
  await asSystem(deps.db, link.orgId, (tx) => offerOpened(deps, tx, link.orgId, link.quoteId));
});
