import type { ReactNode } from "react";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/ui";
import { guard } from "@/server/guard";
import type { MoneyPage } from "@/server/guest-money";
import { loadMoneyOut } from "./money.actions";

/** The frame of the two pages where money leaves: whose it is, the way back, and the words. */
export async function MoneyOutPage({
  bookingId,
  page,
  title,
  crumb,
  children,
}: {
  bookingId: string;
  page: "give-back" | "deposit";
  /** Under `reservations.money`; both take the guest's first name. */
  title: "give.title" | "settle.title";
  crumb: "back" | "deposit.title";
  children: (p: MoneyPage & { name: string; locale: string }) => ReactNode | Promise<ReactNode>;
}) {
  const [v, tr, t, locale, messages] = await Promise.all([
    guard(() => loadMoneyOut({ bookingId, page })),
    getTranslations("reservations"),
    getTranslations("reservations.money"),
    getLocale(),
    getMessages(),
  ]);
  const name = v.guest?.first ?? tr("guest");
  const { money } = messages.reservations as { money: Record<string, unknown> };
  return (
    <NextIntlClientProvider
      locale={locale}
      messages={{ system: messages.system, reservations: { money } } as typeof messages}
    >
      <div className="flex flex-col gap-5" data-testid={`${page}-page`}>
        <PageHeader
          title={t(title, { name })}
          tabs={false}
          crumb={[
            { href: "/reservations", label: tr("title") },
            {
              href: `/reservations/${bookingId}#money`,
              label: v.guest?.short ?? tr("reservation"),
            },
            { label: t(crumb) },
          ]}
        />
        {await children({ ...v, name, locale })}
      </div>
    </NextIntlClientProvider>
  );
}
