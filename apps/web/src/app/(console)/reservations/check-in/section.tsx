import { cache } from "react";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { CheckInCard } from "@/components/check-in-panel";
import { Chip } from "@/components/ui";
import { partOf } from "@/server/guard";
import { loadCheckInPanel } from "./check-in.actions";

/** One load per request: the chip next to the name and the card read the same check-in. */
const panelOf = cache((propertyId: string, bookingId: string) =>
  partOf(() => loadCheckInPanel({ propertyId, bookingId })),
);
interface OfStay {
  propertyId: string;
  bookingId: string;
}

/** The online check-in of one stay, on the page of its reservation (spec 10 §10.6a). */
export async function CheckInSection({ propertyId, bookingId }: OfStay) {
  const [panel, locale, messages] = await Promise.all([
    panelOf(propertyId, bookingId),
    getLocale(),
    getMessages(),
  ]);
  if (!panel) return null;
  return (
    <NextIntlClientProvider
      locale={locale}
      messages={{ checkInDesk: messages.checkInDesk, checkIn: messages.checkIn }}
    >
      <CheckInCard panel={panel} />
    </NextIntlClientProvider>
  );
}

/** The same in one word, among the chips under the guest's name. */
export async function CheckInChip({ propertyId, bookingId }: OfStay) {
  const [panel, t] = await Promise.all([
    panelOf(propertyId, bookingId),
    getTranslations("checkInDesk.card"),
  ]);
  if (!panel || panel.steps.length === 0 || panel.forgotten) return null;
  return (
    <a href="#check-in" className="rounded-full">
      <Chip color={panel.done ? "success" : "warning"}>
        {t(panel.done ? "chipDone" : "chipOpen")}
      </Chip>
    </a>
  );
}
