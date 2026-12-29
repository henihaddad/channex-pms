import { cookies, headers } from "next/headers";
import { getRequestConfig } from "next-intl/server";
import { frenchSpacing, LINK_LANGUAGES, readLanguages, type LinkLanguage } from "@pms/core";
import { cameByLink, currentLink } from "../server/link";

/**
 * The interface languages offered and resolved. Spanish and Portuguese (messages/es.json,
 * pt.json) cover a small part of the console, so offering them there showed English under a Spanish
 * label and a wrong `lang` attribute (WCAG 3.1.1); they come back here once complete. The page behind
 * a link of somebody's own is complete in them, and has all of `LINK_LANGUAGES`.
 */
export const LOCALES = ["en", "fr", "ar"] as const satisfies readonly LinkLanguage[];
export const RTL_LOCALES: ReadonlySet<string> = new Set(["ar"]);

const among =
  <L extends LinkLanguage>(languages: readonly L[]) =>
  (tag: string | undefined): tag is L =>
    (languages as readonly (string | undefined)[]).includes(tag);

/**
 * Every language the reader asks for, the best first: the one picked here (cookie), then those of
 * the browser. Also ones we do not offer, for what a host has written in them (GUIDE-2).
 */
export async function readerLanguages(): Promise<string[]> {
  const picked = (await cookies()).get("pms_locale")?.value;
  const accept = (await headers()).get("accept-language") ?? "";
  return readLanguages([...(among(LOCALES)(picked) ? [picked] : []), ...accept.split(",")]);
}

/**
 * Per-user locale, independent of any property's locale (spec 13 §13.8): cookie, then
 * Accept-Language, then en. Behind a link it is the language of the person it belongs to, whatever
 * this browser was used for before.
 */
export async function resolveLocale(): Promise<LinkLanguage> {
  if (!(await cameByLink())) return browserLocale();
  const link = await currentLink();
  return link?.locale ?? (await readerLanguages()).find(among(LINK_LANGUAGES)) ?? "en";
}
/** The language of whoever sits at this browser, whosever page they are looking at. */
export const browserLocale = async (): Promise<(typeof LOCALES)[number]> =>
  (await readerLanguages()).find(among(LOCALES)) ?? "en";

type Messages = Record<string, unknown>;
/** A locale file may lag behind English; missing keys fall back to the English string, never to the key. */
function merge(base: Messages, over: Messages): Messages {
  const out: Messages = { ...base };
  for (const [k, v] of Object.entries(over))
    out[k] =
      v && typeof v === "object" && base[k] && typeof base[k] === "object"
        ? merge(base[k] as Messages, v as Messages)
        : v;
  return out;
}

/** Every string of a catalogue, rewritten. */
const written = (messages: Messages, say: (text: string) => string): Messages =>
  Object.fromEntries(
    Object.entries(messages).map(([k, v]) => [
      k,
      typeof v === "string" ? say(v) : v && typeof v === "object" ? written(v as Messages, say) : v,
    ]),
  );

/** The merged catalogue per locale, built once per server instance instead of on every request. */
const merged = new Map<LinkLanguage, Messages>();

/**
 * The reader's language, unless a page asks for another one by name (`getTranslations({locale})`):
 * what is written to a guest is in the guest's language, whoever prints it.
 */
export default getRequestConfig(async ({ locale: asked }) => {
  const locale = among(LINK_LANGUAGES)(asked) ? asked : await resolveLocale();
  let messages = merged.get(locale);
  if (!messages) {
    const en = (await import("../messages/en.json")).default as Messages;
    const own =
      locale === "en" ? en : ((await import(`../messages/${locale}.json`)).default as Messages);
    messages =
      locale === "en" ? en : merge(en, locale === "fr" ? written(own, frenchSpacing) : own);
    merged.set(locale, messages);
  }
  return { locale, messages };
});
