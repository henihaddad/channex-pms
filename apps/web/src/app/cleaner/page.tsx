import { SessionKeepAlive } from "@/components/session-keep-alive";
import { redirect } from "next/navigation";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { cleanerLanguage } from "@pms/core";
import { CLEAN_WORDS, cleanerPhoneWords } from "@/components/clean-words";
import { asApp } from "@/lib/as-app";
import { phoneKey, whoIs } from "@/server/phone";
import { currentOrgId, currentSession } from "@/server/session";
import { CleanerApp, MyPhone } from "./cleaner-app";

export async function generateMetadata() {
  const [t, locale] = await Promise.all([getTranslations("cleaner"), getLocale()]);
  return {
    title: t("title"),
    ...asApp(`/app.webmanifest?for=cleaner&lang=${locale}`, t("title")),
  };
}

/** The cleaner PWA (spec 08 §8.7): a phone in a stairwell, offline-tolerant (OPS-6), in the cleaner's language. */
export default async function CleanerPage() {
  const session = await currentSession();
  if (!session) redirect("/login");
  const [locale, messages, orgId, publicKey] = await Promise.all([
    getLocale(),
    getMessages(),
    currentOrgId(),
    phoneKey(),
  ]);
  const words = CLEAN_WORDS[cleanerLanguage(locale)];
  return (
    <>
      <SessionKeepAlive />
      {/* the root layout sends only a few namespaces to the client; this screen needs its own */}
      <NextIntlClientProvider locale={locale} messages={{ cleaner: messages.cleaner }}>
        <CleanerApp today={new Date().toISOString().slice(0, 10)}>
          {orgId ? (
            <MyPhone
              who={whoIs(orgId, session.userId)}
              publicKey={publicKey}
              title={words.phone.title}
              words={cleanerPhoneWords(words)}
            />
          ) : null}
        </CleanerApp>
      </NextIntlClientProvider>
    </>
  );
}
