import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { Card, EmptyState, LinkButton } from "@/components/ui";
import { guard } from "@/server/guard";
import type { QuoteForm as Form } from "@/server/quotes";
import { QuoteForm, type Seen } from "./quote-form";
import { previewQuoteAction } from "./quotes.actions";
import { startOf } from "./start";
import { wishOf } from "./wish";

/** The languages our mails to guests are written in. */
const LANGUAGES = ["en", "fr", "es", "pt", "ar"];

/** The form with everything it needs, for a new quote and for one that is being changed. */
export async function QuoteEditor({
  form,
  query = {},
  back,
}: {
  form: Form;
  query?: Record<string, string | undefined>;
  back: string;
}) {
  const [t, locale, messages] = await Promise.all([
    getTranslations("quotes"),
    getLocale(),
    getMessages(),
  ]);
  if (form.homes.length === 0)
    return (
      <Card>
        <EmptyState
          title={t("noHomes")}
          description={t("noHomesHint")}
          action={
            <LinkButton href="/properties/new" variant="primary">
              {t("addHome")}
            </LinkButton>
          }
        />
      </Card>
    );
  const start = startOf(form, query, LANGUAGES.includes(locale) ? locale : "en");
  const wish = wishOf(start, form);
  const seen = wish ? await guard(() => previewQuoteAction(wish)) : null;
  const first: Seen = !seen
    ? null
    : seen.ok
      ? { ok: true, view: seen }
      : { ok: false, code: seen.code };
  const names = new Intl.DisplayNames([locale], { type: "language" });
  return (
    // the root layout sends only a few namespaces to the client
    <NextIntlClientProvider locale={locale} messages={{ quotes: messages.quotes }}>
      <QuoteForm
        form={form}
        start={start}
        first={first}
        languages={LANGUAGES.map((code) => ({ code, name: names.of(code) ?? code }))}
        back={back}
      />
    </NextIntlClientProvider>
  );
}
