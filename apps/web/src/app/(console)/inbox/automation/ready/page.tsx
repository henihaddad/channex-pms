import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { AUTOPILOT_LANGUAGES } from "@pms/core";
import { languageName } from "@/components/autopilot-text";
import { ruleMoment, type SayInbox } from "@/components/automation-text";
import { May } from "@/components/doors";
import { FilledText } from "@/components/filled-text";
import Link from "@/components/link";
import type { SayWords } from "@/components/message-words";
import { Card, Chip, LinkButton, PageHeader } from "@/components/ui";
import { guard } from "@/server/guard";
import { loadMessageLibrary } from "../../messages.actions";
import { Gaps } from "./gaps";
import { MessageSwitch, SwitchAllOn } from "./switches";
import { Whose } from "./whose";

export async function generateMetadata() {
  const t = await getTranslations("readyMessages");
  return { title: t("title") };
}

const OTHERS = [
  { key: "invite", href: "/reservations/check-in/settings" },
  { key: "remind", href: "/reservations/check-in/settings" },
  { key: "offersBefore", href: "/reservations/extras" },
  { key: "offersLeaving", href: "/reservations/extras" },
] as const;

/**
 * Ready-made messages (spec 09 §9.5a), for guest relations and for the owner-operator who writes
 * to everybody alone: what nearly every guest has to hear, in the order they hear it, as the
 * guest of a listing would read it, with one switch each.
 */
export default async function ReadyMessagesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const sp = await searchParams;
  const locale = await getLocale();
  const t = await getTranslations("readyMessages");
  const words = (await getTranslations("messageWords")) as unknown as SayWords;
  const inbox = (await getTranslations("inbox")) as unknown as SayInbox;
  const view = await guard(() =>
    loadMessageLibrary({ listing: sp.listing ?? null, language: sp.language ?? null }),
  );
  const messages = await getMessages();
  const off = view.messages.filter((m) => !m.on).map((m) => m.key);
  const others = OTHERS.map((o) => ({ ...o, message: view.others[o.key] }));

  return (
    <NextIntlClientProvider locale={locale} messages={{ readyMessages: messages.readyMessages! }}>
      <div className="flex flex-col gap-5" data-testid="ready-page">
        <PageHeader
          title={t("title")}
          description={t("lead")}
          crumb={[{ href: "/inbox/automation", label: inbox("automation") }, { label: t("title") }]}
          actions={<SwitchAllOn keys={off} />}
        />
        <Card
          className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4"
          data-testid="ready-whose"
        >
          <div className="min-w-0 max-w-[60ch] flex-1 basis-72">
            <h2 className="text-base font-bold">{t("preview")}</h2>
            <p className="mt-0.5 text-sm text-muted">
              {t(view.listing ? "previewSub" : "previewNone")}
            </p>
          </div>
          <Whose
            listings={view.listings}
            listing={view.listing}
            language={view.language}
            languages={AUTOPILOT_LANGUAGES.map((code) => ({
              code,
              name: languageName(code, locale),
            }))}
          />
        </Card>
        <ol className="flex flex-col gap-4">
          {view.messages.map((m) => (
            <li key={m.key}>
              <Card
                className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:gap-8"
                data-testid={`message-${m.key}`}
              >
                <div className="flex min-w-0 flex-col gap-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h2 className="font-display text-base font-semibold">
                        {t(`names.${m.key}`)}
                      </h2>
                      <p className="text-[13px] text-muted" data-testid="message-moment">
                        {ruleMoment(m.when, inbox)}
                        {m.minNights ? ` · ${inbox("auto.minNights", { n: m.minNights })}` : ""}
                      </p>
                    </div>
                    <MessageSwitch of={m.key} on={m.on} name={t(`names.${m.key}`)} />
                  </div>
                  <p className="text-[13px] leading-relaxed text-muted">{t(`why.${m.key}`)}</p>
                  <Gaps gaps={m.gaps} t={words} />
                  <p className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[13px]">
                    {m.own ? <Chip>{t("own")}</Chip> : null}
                    <span className="text-muted">
                      {t(m.languages.length >= AUTOPILOT_LANGUAGES.length ? "inAll" : "inSome", {
                        n: m.languages.length,
                        languages: new Intl.ListFormat(locale, { type: "conjunction" }).format(
                          m.languages.map((l) => languageName(l, locale)),
                        ),
                      })}
                    </span>
                    {m.rule ? (
                      <May do="automation:manage">
                        <Link
                          href={`/inbox/automation?rule=${m.rule.id}`}
                          className="font-semibold text-accent hover:underline"
                          aria-label={t("changeNamed", { name: t(`names.${m.key}`) })}
                        >
                          {t("change")}
                        </Link>
                      </May>
                    ) : null}
                  </p>
                </div>
                <FilledText
                  pieces={m.pieces}
                  t={words}
                  testId="message-preview"
                  className="self-start"
                />
              </Card>
            </li>
          ))}
        </ol>
        <Card title={t("others.title")} description={t("others.sub")}>
          <ul className="divide-y divide-border">
            {others.map((o) => (
              <li
                key={o.key}
                className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-3 first:pt-0 last:pb-0"
                data-testid={`other-${o.key}`}
              >
                <div className="min-w-0 flex-1 basis-56">
                  <p className="text-sm font-semibold">{t(`others.${o.key}.name`)}</p>
                  <p className="text-[13px] text-muted">{t(`others.${o.key}.what`)}</p>
                </div>
                <Chip color={o.message?.on ? "success" : "default"}>
                  {t(o.message?.on ? "on" : "off")}
                </Chip>
                <May do="automation:manage">
                  <LinkButton
                    href={o.href}
                    size="sm"
                    aria-label={t("others.openNamed", { name: t(`others.${o.key}.name`) })}
                  >
                    {t("others.open")}
                  </LinkButton>
                </May>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </NextIntlClientProvider>
  );
}
