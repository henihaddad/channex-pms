import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { Card, EmptyState, LinkButton, PageHeader } from "@/components/ui";
import { guard } from "@/server/guard";
import { loadChannelPrices } from "./prices.actions";
import { PricesForm } from "./prices-form";

export async function generateMetadata() {
  const t = await getTranslations("channelPrices");
  return { title: t("title") };
}

/**
 * Prices on each channel (spec 06 §6.6a; personas: the owner-operator and the revenue
 * manager): what each channel keeps, what is added for it, and whether the channel has it.
 */
export default async function ChannelPricesPage() {
  const [view, t, locale, messages] = await Promise.all([
    guard(() => loadChannelPrices()),
    getTranslations("channelPrices"),
    getLocale(),
    getMessages(),
  ]);
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={t("title")} description={t("lead")} />
      {view.channels.length === 0 ? (
        <Card>
          <EmptyState
            title={t("none.title")}
            description={t("none.body")}
            action={
              <LinkButton href="/channels/new" variant="primary">
                {t("none.connect")}
              </LinkButton>
            }
          />
        </Card>
      ) : (
        <NextIntlClientProvider
          locale={locale}
          messages={{ channelPrices: messages.channelPrices }}
        >
          <PricesForm view={view} />
        </NextIntlClientProvider>
      )}
    </div>
  );
}
