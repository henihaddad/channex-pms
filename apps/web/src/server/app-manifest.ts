import { LOCALES, type Locale } from "@/i18n/request";

/**
 * What a phone reads when somebody puts OTAbridge on its Home Screen (W3C Web App Manifest, spec 09
 * §9.13). A phone asks for it without cookies, so the language stands in its address.
 */
export interface AppManifest {
  /** Tells one app from another on a phone that has two of ours; the first page may change. */
  id: string;
  name: string;
  lang: string;
  start: string;
  shortcuts?: { name: string; url: string }[];
}

const ICONS = [
  { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
  { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
  { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
];

export const manifestResponse = ({ start, ...m }: AppManifest): Response =>
  Response.json(
    {
      ...m,
      short_name: m.name,
      dir: m.lang === "ar" ? "rtl" : "ltr",
      start_url: start,
      scope: "/",
      display: "standalone",
      background_color: "#f4f5f4",
      theme_color: "#ffffff",
      icons: ICONS,
      shortcuts: (m.shortcuts ?? []).map((s) => ({ ...s, icons: [ICONS[0]] })),
    },
    {
      headers: {
        "content-type": "application/manifest+json; charset=utf-8",
        "cache-control": "private, max-age=3600",
      },
    },
  );

/** The console, or the page of a cleaner who signs in, by `?for=cleaner`. */
export async function appManifest(asked: URLSearchParams): Promise<Response> {
  const lang: Locale = LOCALES.find((l) => l === asked.get("lang")) ?? "en";
  const { default: words } = (await import(`../messages/${lang}.json`)) as {
    default: {
      nav: Record<"inbox" | "calendar" | "newReservation", string>;
      cleaner: { title: string };
    };
  };
  if (asked.get("for") === "cleaner")
    return manifestResponse({ id: "/cleaner", name: words.cleaner.title, lang, start: "/cleaner" });
  return manifestResponse({
    id: "/",
    name: "OTAbridge",
    lang,
    start: "/",
    shortcuts: [
      { name: words.nav.inbox, url: "/inbox" },
      { name: words.nav.calendar, url: "/calendar" },
      { name: words.nav.newReservation, url: "/reservations/new" },
    ],
  });
}
