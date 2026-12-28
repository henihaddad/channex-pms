/**
 * What a phone shows (spec 09 §9.13): a title that can be read at a glance and a line or two
 * under it, in the language of whoever holds it. Things that are also mails say what the mail
 * says, so that nobody wonders whether they are the same.
 */
import { channelKey, channelTitle } from "@pms/core";
import { BRIEF } from "./brief-copy.js";
import { briefAmount, briefStay } from "./brief.js";
import type { CLEANER } from "./cleaner-copy.js";
import { contentOf, type Mail } from "./compose.js";

export interface PhoneStay {
  home: string;
  /** Null where names stay off the lock screen, or nobody knows them. */
  guest: string | null;
  arrival: string;
  departure: string;
  channel: string | null;
  /** Null for whoever does not see money. */
  totalMinor: number | null;
  currency: string;
}

export type PhoneNews =
  | { kind: "booked" | "cancelled" | "price"; stay: PhoneStay }
  | { kind: "dates"; stay: PhoneStay; was: { arrival: string; departure: string } | null }
  | {
      kind: "message";
      home: string;
      guest: string | null;
      /** Null where the words stay off the lock screen. */
      text: string | null;
      /** The autopilot wrote an answer that a person has to send. */
      ready: boolean;
    }
  | {
      /** To book, or to change a stay: the channel waits for a yes or a no. */
      kind: "request";
      change: boolean;
      stay: Omit<PhoneStay, "channel" | "totalMinor" | "currency">;
      /** The hour it stops waiting, on the clock of the home. */
      until: { at: string; timezone: string } | null;
    }
  | { kind: "notice"; mail: Omit<Mail, "to" | "locale" | "key"> }
  | { kind: "test"; label: string }
  | {
      kind: "several";
      counts: Partial<Record<"booked" | "cancelled" | "changed" | "waiting" | "notices", number>>;
      homes: readonly string[];
    };

export interface PhoneText {
  title: string;
  body: string;
  lang: string;
  dir: "rtl" | "auto";
}

type Forms = Partial<Record<Intl.LDMLPluralRule, string>> & { other: string };
interface PhoneCopy {
  title: Record<
    "booked" | "cancelled" | "dates" | "price" | "hidden" | "request" | "changeRequest",
    string
  >;
  was: string;
  until: string;
  hidden: string;
  file: string;
  ready: string;
  test: { title: string; body: string };
  count: Record<"changed" | "waiting" | "notices", Forms>;
}

const COPY: Record<keyof typeof BRIEF, PhoneCopy> = {
  en: {
    title: {
      booked: "New booking: {home}",
      cancelled: "Cancelled: {home}",
      dates: "New dates: {home}",
      price: "New price: {home}",
      hidden: "A guest wrote: {home}",
      request: "Wants to book: {home}",
      changeRequest: "Wants to change: {home}",
    },
    was: "before: {stay}",
    until: "Answer by {until}.",
    hidden: "Open the conversation to read it.",
    file: "Sent a picture or a file.",
    ready: "An answer is ready for you to send.",
    test: {
      title: "It works",
      body: "{label} will ring like this. You choose what for, and when it stays quiet.",
    },
    count: {
      changed: { one: "{n} change", other: "{n} changes" },
      waiting: { one: "{n} guest waiting", other: "{n} guests waiting" },
      notices: { one: "{n} other notice", other: "{n} other notices" },
    },
  },
  fr: {
    title: {
      booked: "Nouvelle réservation : {home}",
      cancelled: "Annulation : {home}",
      dates: "Nouvelles dates : {home}",
      price: "Nouveau prix : {home}",
      hidden: "Message d’un voyageur : {home}",
      request: "Demande de réservation : {home}",
      changeRequest: "Demande de modification : {home}",
    },
    was: "avant : {stay}",
    until: "Répondez avant le {until}.",
    hidden: "Ouvrez la conversation pour le lire.",
    file: "A envoyé une image ou un fichier.",
    ready: "Une réponse est prête à être envoyée.",
    test: {
      title: "Ça marche",
      body: "{label} vous préviendra comme ceci. Vous choisissez pour quoi, et quand il se tait.",
    },
    count: {
      changed: { one: "{n} modification", other: "{n} modifications" },
      waiting: { one: "{n} voyageur attend", other: "{n} voyageurs attendent" },
      notices: { one: "{n} autre avis", other: "{n} autres avis" },
    },
  },
  ar: {
    title: {
      booked: "حجز جديد: {home}",
      cancelled: "إلغاء حجز: {home}",
      dates: "تواريخ جديدة: {home}",
      price: "سعر جديد: {home}",
      hidden: "رسالة من ضيف: {home}",
      request: "طلب حجز: {home}",
      changeRequest: "طلب تعديل: {home}",
    },
    was: "سابقًا: {stay}",
    until: "أجب قبل {until}.",
    hidden: "افتح المحادثة لقراءتها.",
    file: "أرسل صورة أو ملفًا.",
    ready: "هناك ردّ جاهز للإرسال.",
    test: {
      title: "التنبيهات تعمل",
      body: "هكذا سينبّهك {label}. أنت تختار بشأن ماذا، ومتى يبقى صامتًا.",
    },
    count: {
      changed: {
        one: "تعديل واحد",
        two: "تعديلان",
        few: "{n} تعديلات",
        many: "{n} تعديلًا",
        other: "{n} تعديل",
      },
      waiting: {
        one: "ضيف ينتظر",
        two: "ضيفان ينتظران",
        few: "{n} ضيوف ينتظرون",
        many: "{n} ضيفًا ينتظر",
        other: "{n} ضيف ينتظر",
      },
      notices: {
        one: "إشعار آخر",
        two: "إشعاران آخران",
        few: "{n} إشعارات أخرى",
        many: "{n} إشعارًا آخر",
        other: "{n} إشعار آخر",
      },
    },
  },
};

/** For whoever cleans with a link, in the languages their page has (spec 08 §8.7a). */
const CLEANERS: Record<keyof typeof CLEANER, { title: string; body: string; count: Forms }> = {
  en: {
    title: "It works",
    body: "You will hear here about new, changed and cancelled cleans.",
    count: { one: "{n} piece of news about your cleans", other: "{n} things are new" },
  },
  fr: {
    title: "Ça marche",
    body: "Vous serez prévenu ici des ménages nouveaux, modifiés ou annulés.",
    count: { one: "{n} nouveauté", other: "{n} nouveautés" },
  },
  es: {
    title: "Funciona",
    body: "Aquí le avisaremos de las limpiezas nuevas, cambiadas o canceladas.",
    count: { one: "{n} novedad", other: "{n} novedades" },
  },
  pt: {
    title: "Está a funcionar",
    body: "Aqui recebe avisos de limpezas novas, alteradas ou canceladas.",
    count: { one: "{n} novidade", other: "{n} novidades" },
  },
  ar: {
    title: "التنبيهات تعمل",
    body: "ستصلك هنا أخبار التنظيفات الجديدة والمعدّلة والملغاة.",
    count: {
      one: "خبر جديد واحد",
      two: "خبران جديدان",
      few: "{n} أخبار جديدة",
      many: "{n} خبرًا جديدًا",
      other: "{n} خبر جديد",
    },
  },
};

/** What fits on a locked phone; the rest is a tap away. */
const LONGEST = 180;
const short = (text: string, most = LONGEST): string => {
  const line = text.replace(/\s+/gu, " ").trim();
  const letters = [...line];
  return letters.length <= most
    ? line
    : `${letters
        .slice(0, most - 1)
        .join("")
        .trimEnd()}…`;
};

/** A cleaner's phone: that it works, or that there is more than one thing to look at. */
export function cleanerPhoneText(count: number | null, locale: string): PhoneText {
  const asked = locale.toLowerCase().split(/[-_]/)[0] ?? "en";
  const lang = asked in CLEANERS ? (asked as keyof typeof CLEANERS) : "en";
  const c = CLEANERS[lang];
  if (count === null) return shown(c.title, c.body, lang);
  const forms = c.count[new Intl.PluralRules(lang).select(count)] ?? c.count.other;
  return shown(forms.replace("{n}", String(count)), "", lang);
}

export function phoneText(news: PhoneNews, locale: string, appUrl: string): PhoneText {
  const asked = locale.toLowerCase().split(/[-_]/)[0] ?? "en";
  if (news.kind === "notice") {
    const { content, lang } = contentOf({ ...news.mail, to: "", locale }, appUrl);
    const rows = content.sections?.[0]?.rows.slice(0, 3).map((r) => r.what) ?? [];
    return shown(
      content.subject,
      (rows.length > 0 ? rows : content.paragraphs.slice(0, 2)).join("\n"),
      lang,
    );
  }
  const lang = asked in COPY ? (asked as keyof typeof COPY) : "en";
  const c = COPY[lang];
  const plural = new Intl.PluralRules(lang);
  // a name, a date or an amount keeps its own direction in an Arabic line
  const own = (text: string): string => (text === "" ? "" : `\u2068${text}\u2069`);
  const fill = (text: string, values: Record<string, string>): string =>
    text.replace(/\{(\w+)\}/g, (_, key: string) => own(values[key] ?? ""));
  const count = (forms: Forms, n: number): string =>
    (forms[plural.select(n)] ?? forms.other).replace("{n}", String(n));
  const line = (parts: readonly (string | null | false)[]): string =>
    parts
      .filter((p): p is string => typeof p === "string" && p !== "")
      .map(own)
      .join(" · ");

  switch (news.kind) {
    case "test":
      return shown(c.test.title, fill(c.test.body, { label: news.label }), lang);
    case "message": {
      const words = news.text === null ? c.hidden : short(news.text) || c.file;
      return shown(
        news.text === null
          ? fill(c.title.hidden, { home: news.home })
          : line([news.guest && short(news.guest, 40), news.home]),
        [news.text === null ? words : own(words), ...(news.ready ? [c.ready] : [])].join("\n"),
        lang,
      );
    }
    case "request": {
      const { stay, until } = news;
      const nights = Math.round(
        (Date.parse(stay.departure) - Date.parse(stay.arrival)) / 86_400_000,
      );
      const hour =
        until &&
        new Intl.DateTimeFormat(lang === "en" ? "en-GB" : lang, {
          day: "numeric",
          month: "short",
          hour: "2-digit",
          minute: "2-digit",
          timeZone: until.timezone,
        }).format(new Date(until.at));
      return shown(
        fill(c.title[news.change ? "changeRequest" : "request"], { home: stay.home }),
        [
          line([
            stay.guest && short(stay.guest, 40),
            briefStay(stay.arrival, stay.departure, lang),
            count(BRIEF[lang].count.nights, nights),
          ]),
          ...(hour ? [fill(c.until, { until: hour })] : []),
        ].join("\n"),
        lang,
      );
    }
    case "several": {
      const { booked = 0, cancelled = 0, changed = 0, waiting = 0, notices = 0 } = news.counts;
      const parts = [
        booked > 0 && count(BRIEF[lang].count.booked, booked),
        waiting > 0 && count(c.count.waiting, waiting),
        changed > 0 && count(c.count.changed, changed),
        cancelled > 0 && count(BRIEF[lang].count.cancelled, cancelled),
        notices > 0 && count(c.count.notices, notices),
      ].filter((p): p is string => p !== false);
      return shown(
        parts.join(BRIEF[lang].comma),
        short(news.homes.map(own).join(BRIEF[lang].comma), 160),
        lang,
      );
    }
    default: {
      const { stay } = news;
      const nights = Math.round(
        (Date.parse(stay.departure) - Date.parse(stay.arrival)) / 86_400_000,
      );
      const was =
        news.kind === "dates" && news.was
          ? fill(c.was, { stay: briefStay(news.was.arrival, news.was.departure, lang) })
          : null;
      return shown(
        fill(c.title[news.kind], { home: stay.home }),
        [
          line([
            stay.guest && short(stay.guest, 40),
            briefStay(stay.arrival, stay.departure, lang),
            news.kind !== "cancelled" && count(BRIEF[lang].count.nights, nights),
            channelKey(stay.channel ?? "") === "direct"
              ? BRIEF[lang].direct
              : channelTitle(stay.channel),
            stay.totalMinor !== null &&
              news.kind !== "cancelled" &&
              briefAmount(stay.totalMinor, stay.currency, lang),
          ]),
          ...(was ? [was] : []),
        ].join("\n"),
        lang,
      );
    }
  }
}

function shown(title: string, body: string, lang: string): PhoneText {
  const rtl = lang === "ar";
  // the marks that keep names apart are only needed where the line runs the other way
  const plain = (text: string): string => (rtl ? text : text.replace(/[\u2066-\u2069]/g, ""));
  return { title: plain(title), body: plain(body), lang, dir: rtl ? "rtl" : "auto" };
}
