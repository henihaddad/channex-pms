import { dayHere } from "@/server/today";
import Link from "@/components/link";
import { SessionKeepAlive } from "@/components/session-keep-alive";
import { redirect } from "next/navigation";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { cleanerLanguage } from "@pms/core";
import { CLEAN_WORDS, cleanerPhoneWords } from "@/components/clean-words";
import { Button } from "@/components/ui";
import { LOCALES } from "@/i18n/request";
import { asApp } from "@/lib/as-app";
import { startPage } from "@/lib/console-map";
import { memberships } from "@/server/auth-flows";
import { myRights } from "@/server/my-rights";
import { phoneKey, whoIs } from "@/server/phone";
import { currentOrgId, currentSession } from "@/server/session";
import { logoutAction } from "../(auth)/auth.actions";
import { setLocaleAction, switchOrgAction } from "../(console)/shell.actions";
import { CleanerApp, MyPhone } from "./cleaner-app";

export async function generateMetadata() {
  const [t, locale] = await Promise.all([getTranslations("cleaner"), getLocale()]);
  return {
    title: t("title"),
    ...asApp(`/app.webmanifest?for=cleaner&lang=${locale}`, t("title")),
  };
}

/**
 * The cleaner PWA (spec 08 §8.7): a phone in a stairwell, offline-tolerant (OPS-6), in the
 * cleaner's language. For a cleaner it is the whole product (spec 02 §2.4a), so its foot has what
 * others find in the console's menu: the languages, their other hosts and the way out.
 */
export default async function CleanerPage() {
  const session = await currentSession();
  if (!session) redirect("/login");
  const [locale, messages, orgId, publicKey, hosts, rights, here, t, tn, ts] = await Promise.all([
    getLocale(),
    getMessages(),
    currentOrgId(),
    phoneKey(),
    memberships(session.userId),
    myRights(),
    dayHere(),
    getTranslations("cleaner"),
    getTranslations("nav"),
    getTranslations("system"),
  ]);
  const words = CLEAN_WORDS[cleanerLanguage(locale)];
  const others = hosts.filter((h) => h.orgId !== orgId);
  return (
    <>
      <SessionKeepAlive />
      {/* the root layout sends only a few namespaces to the client; this screen needs its own */}
      <NextIntlClientProvider locale={locale} messages={{ cleaner: messages.cleaner }}>
        <CleanerApp here={here}>
          {orgId ? (
            <MyPhone
              who={whoIs(orgId, session.userId)}
              publicKey={publicKey}
              title={words.phone.title}
              words={cleanerPhoneWords(words)}
            />
          ) : null}
          <footer className="flex flex-col gap-4 pt-2 pb-6 text-sm">
            {others.length > 0 ? (
              <form action={switchOrgAction} data-testid="other-hosts">
                <p className="mb-2 text-muted">{t("otherHosts")}</p>
                <div className="flex flex-wrap gap-2">
                  {others.map((o) => (
                    <Button
                      key={o.orgId}
                      type="submit"
                      name="org"
                      value={o.orgId}
                      variant="secondary"
                      size="lg"
                    >
                      <bdi>{o.name}</bdi>
                    </Button>
                  ))}
                </div>
              </form>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <form
                action={setLocaleAction}
                className="flex flex-wrap gap-1"
                aria-label={tn("language")}
              >
                {LOCALES.map((l) => (
                  <button
                    key={l}
                    type="submit"
                    name="locale"
                    value={l}
                    lang={l}
                    aria-pressed={l === locale}
                    className="min-h-11 rounded-full border border-border-control px-3.5 text-foreground hover:bg-default aria-pressed:border-accent aria-pressed:font-semibold aria-pressed:text-accent"
                  >
                    {tn(`languages.${l}`)}
                  </button>
                ))}
              </form>
              <span className="flex-1" />
              <Link
                href="/account"
                className="px-2 py-2.5 font-semibold text-accent hover:underline"
              >
                {tn("account")}
              </Link>
              {startPage(rights) === "/cleaner" ? (
                <form action={logoutAction}>
                  <Button type="submit" variant="ghost" size="lg" data-testid="sign-out">
                    {tn("signOut")}
                  </Button>
                </form>
              ) : (
                <Link href="/" className="font-semibold text-accent hover:underline">
                  {ts("backToToday")}
                </Link>
              )}
            </div>
          </footer>
        </CleanerApp>
      </NextIntlClientProvider>
    </>
  );
}
