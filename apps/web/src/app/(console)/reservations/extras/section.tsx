import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages } from "next-intl/server";
import { StayExtrasCard } from "@/components/stay-extras-card";
import { partOf } from "@/server/guard";
import { loadStayExtras } from "./extras.actions";

/** The extras of one stay, on the page of its reservation (spec 10 §10.5a). */
export async function StayExtrasSection(stay: { propertyId: string; bookingId: string }) {
  const [panel, locale, messages] = await Promise.all([
    partOf(() => loadStayExtras(stay)),
    getLocale(),
    getMessages(),
  ]);
  if (!panel) return null;
  return (
    <NextIntlClientProvider locale={locale} messages={{ stayExtras: messages.stayExtras }}>
      <StayExtrasCard panel={panel} />
    </NextIntlClientProvider>
  );
}
