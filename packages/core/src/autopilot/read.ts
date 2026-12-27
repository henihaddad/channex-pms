import {
  ARRIVING,
  AT_HOME,
  BY_CAR,
  CLOCK_WORDS,
  CLOSING,
  CODE,
  CODE_PLACES,
  COMMON,
  COST,
  DISTANCE,
  EXISTS_WORDS,
  GREETING,
  HIGH,
  HOW,
  HOW_WORDS,
  ISSUES,
  KEY_PLACES,
  LACKING,
  LEAVING,
  LEFT,
  NOTHING,
  OPEN_QUESTION,
  PERSON,
  PLEASANTRIES,
  PRAISE,
  SUBJECTS,
  TAG,
  TALK,
  THANKS,
  THE_STAY,
  TOPICS,
  URGENT,
  WHEN,
  WIFI_DETAILS,
  WISH,
} from "./lexicon.js";
import { languageOf } from "./language.js";
import { asks, clausesOf, DATE_WORD, type Clause, Lexeme, stem } from "./text.js";
import {
  AUTOPILOT_LANGUAGES,
  AUTOPILOT_SUBJECTS,
  type AutopilotLanguage,
  type AutopilotSubject,
  type AutopilotTopic,
  type GuestIssue,
  type PersonTopic,
  type Reading,
  type Wants,
} from "./types.js";

/** Longer than this is a letter, and a letter deserves a person. */
export const LONGEST_MESSAGE = 900;

const isLanguage = (l: string | null): l is AutopilotLanguage =>
  (AUTOPILOT_LANGUAGES as readonly (string | null)[]).includes(l);

/** `HH:MM` to minutes; the small hours belong to the evening before. */
export const eveningMinutes = (hhmm: string): number => {
  const [h = 0, m = 0] = hhmm.split(":").map(Number);
  return (h < 5 ? h + 24 : h) * 60 + m;
};

/** The latest time in a sentence: "we land at 18:35 so we should be there around 20:00". */
export function timeIn(words: string): { time: string; sure: boolean } | null {
  let latest: { time: string; sure: boolean } | null = null;
  let left = words;
  for (let i = 0; i < 3; i++) {
    const found = firstTimeIn(left);
    if (!found) break;
    if (!latest || eveningMinutes(found.time) > eveningMinutes(latest.time)) latest = found;
    left = found.rest;
  }
  return latest && { time: latest.time, sure: latest.sure };
}

const HALF = "am|pm|a m|p m|h|hs|uhr|heures?|horas?|o clock|مساء|صباحا|ليلا";
const FULL_TIME = new RegExp(`(?:^| )(\\d{1,2}):(\\d{2})(?: ?(${HALF}))?(?= |$)`, "u");
const HOUR = new RegExp(`(?:^| )(\\d{1,2})()(?: ?(${HALF}))(?= |$)`, "u");
const BARE_HOUR =
  /(?:^| )(?:at|by|around|about|a|as|vers|sobre|pelas|les|las|ساعه|حوالي) (\d{1,2})()()(?= |$)/u;
const EVENING =
  /(?:^| )(?:pm|afternoon|evening|night|tonight|soir|soiree|tarde|tardes|noche|noite|مساء|ليلا|ليله)(?= |$)/u;
const MORNING = /(?:^| )(?:morning|matin|manana|manha|صباحا|صباح)(?= |$)/u;
const NAMED: ReadonlyArray<readonly [RegExp, string]> = [
  [/(?:^| )(?:midnight|minuit|medianoche|meia noite|منتصف ليل|منتصف ليله)(?= |$)/u, "00:00"],
  [/(?:^| )(?:noon|midday|midi|mediodia|meio dia|ظهر|ظهرا)(?= |$)/u, "12:00"],
];

/** A clock time. `sure` is false for "at 8", which could be either half of the day. */
function firstTimeIn(words: string): { time: string; sure: boolean; rest: string } | null {
  // "apres midi" is the afternoon, not twelve o'clock
  const text = words.replace(/(?:^| )apres midi(?= |$)/gu, " afternoon");
  const m = FULL_TIME.exec(text) ?? HOUR.exec(text) ?? BARE_HOUR.exec(text);
  if (m) {
    const rest = text.replace(m[0], "");
    const hour = Number(m[1]);
    const minute = m[2] ? Number(m[2]) : 0;
    if (hour > 24 || minute > 59) return null;
    const half = (m[3] ?? "").replace(" ", "");
    const clock24 = m[2] !== "" || /^(?:h|hs|heures?|horas?|uhr)$/u.test(half);
    const pm = /^(?:pm|مساء|ليلا)$/u.test(half) || (hour < 12 && EVENING.test(text));
    const am = /^(?:am|صباحا)$/u.test(half) || (!pm && hour <= 12 && MORNING.test(text));
    let h = hour % 24;
    if (pm && h < 12) h += 12;
    if (am && h === 12) h = 0;
    return {
      time: `${String(h).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
      // "18:35" and "09:00" are plain; "8:30" and "at 8" could be in the evening
      sure: pm || am || h > 12 || h === 0 || (clock24 && (h >= 10 || m[1]!.startsWith("0"))),
      rest,
    };
  }
  for (const [re, time] of NAMED) {
    if (re.test(text)) return { time, sure: true, rest: text.replace(re, "") };
  }
  return null;
}

/** Dates and head counts: numbers that say when and how many, never what. */
const HARMLESS_NUMBERS =
  /(?:^| )(?:(?:on )?(?:the )?\d{1,2}(?:st|nd|rd|th|er|de)?(?: (?:of|de|to|au|al|a|until) (?:the )?\d{1,2}(?:st|nd|rd|th)?)? (?:de )?(?:january|february|march|april|may|june|july|august|september|october|november|december|janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre|enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre|janeiro|fevereiro|marco|maio|junho|julho|setembro|outubro|novembro|dezembro)|(?:january|february|march|april|may|june|july|august|september|october|november|december) \d{1,2}(?:st|nd|rd|th)?|(?:on |le |el |dia |no dia |the )\d{1,2}(?:st|nd|rd|th|er)?|(?:\d{1,2}|two|three|four|five|six|deux|trois|quatre|cinq|six|dos|tres|cuatro|cinco|seis|dois|duas|quatro) (?:people|persons|adults?|kids?|child|children|guests?|nights?|days?|personnes?|adultes?|enfants?|nuits?|jours?|personas?|adultos?|ninos?|noches?|dias?|pessoas?|criancas?|noites?|اشخاص|ليالي|ايام|اطفال))(?= |$)/gu;

interface Context {
  /** Languages whose patterns count here. */
  languages: readonly AutopilotLanguage[];
  /** What the guest is called, as far as the booking knows. */
  guest: string | null;
  /** The line before was "best regards" or "thank you", so a name may follow. */
  closed: boolean;
  /** What the sentence before asked about, for "is it free?". */
  before: About | null;
}

function restOf(words: string, languages: readonly AutopilotLanguage[], known: readonly Lexeme[]) {
  return words
    .replace(HARMLESS_NUMBERS, " ")
    .split(" ")
    .filter(
      (w) =>
        w !== "" &&
        w !== DATE_WORD &&
        !COMMON.knows(w, languages) &&
        !known.some((k) => k.knows(w, languages)),
    );
}

/** After a hello, one unknown word is a name: "Hi Ana can you send the code". */
function nameAfterHello(words: string, languages: readonly AutopilotLanguage[]): string | null {
  if (!GREETING.matches(words, languages)) return null;
  const list = words.split(" ");
  const at = list.findIndex((w) => !COMMON.knows(w, languages));
  if (at < 1 || at > 3) return null;
  const word = list[at]!;
  return /\d/u.test(word) || isMeaningful(word, languages) ? null : word;
}

/** "Anna" or "McKay", but not "ANNA": a word shouted is as likely a complaint as a name. */
const NAME = /^\p{Lu}\p{M}*(?:['’-]?\p{L}\p{M}*)*\p{Ll}\p{M}*$/u;
/** Whether the guest typed this word the way one types a name. */
const typedAsName = (clause: Clause, word: string): boolean =>
  clause.words.split(" ").some((w, i) => w === word && NAME.test(clause.typed[i] ?? ""));

/** A word some topic is made of cannot be somebody's name. */
function isMeaningful(word: string, languages: readonly AutopilotLanguage[]): boolean {
  return (
    TOPICS.some(([, l]) => l.knows(word, languages)) ||
    AUTOPILOT_SUBJECTS.some((s) => SUBJECTS[s].words.knows(word, languages)) ||
    PERSON.some(([, l]) => l.knows(word, languages)) ||
    [COST, DISTANCE, EXISTS_WORDS, ARRIVING, TALK].some((l) => l.knows(word, languages))
  );
}

const ask = (
  text: string,
  topic: AutopilotTopic,
  more: Partial<Omit<Extract<Reading, { kind: "ask" }>, "text" | "kind" | "topic">> = {},
): Reading => ({
  text,
  kind: "ask",
  topic,
  subject: null,
  wants: "open",
  time: null,
  rest: [],
  ...more,
});

function readClause(clause: Clause, context: Context): Reading[] {
  const { languages } = context;
  const { text } = clause;
  const name = nameAfterHello(clause.words, languages);
  const words = PLEASANTRIES.strip(
    name
      ? clause.words
          .split(" ")
          .filter((w, i, all) => i !== all.indexOf(name))
          .join(" ")
      : clause.words,
    languages,
  );
  if (words === "")
    return [{ text, kind: "talk", thanks: THANKS.matches(clause.words, languages), left: false }];

  // "Do you have an emergency number?" is a question; "it's an emergency" is not
  const emergencyContact = TOPICS[0]![1].matches(words, languages);
  const left = !clause.question && LEFT.matches(words, languages);
  const here = AT_HOME.strip(words, languages);
  const trouble = PERSON.find(
    ([topic, l]) =>
      !(topic === "emergency" && emergencyContact) &&
      !(left && ["service", "lost_item", "late_check_out"].includes(topic)) &&
      l.matches(topic === "emergency" ? here : words, languages),
  );
  if (trouble) return [{ text, kind: "person", topic: trouble[0] }];
  if (here !== words) return [{ text, kind: "person", topic: "change" }];

  const bare = LACKING.strip(words, languages);
  // "we haven't received the code" is asking for it
  const asking = clause.question || bare !== words || asks(words);
  const time = timeIn(bare);
  if (time) {
    const arriving = ARRIVING.matches(bare, languages);
    const leaving = !arriving && LEAVING.matches(bare, languages);
    if (arriving || leaving) {
      const without = bare
        .split(" ")
        .filter((w) => !/^\d+(?::\d+)?(?:am|pm|h|hs)?$/u.test(w))
        .join(" ");
      const rest = restOf(without, languages, [ARRIVING, LEAVING, CLOCK_WORDS]);
      return [
        time.sure
          ? ask(text, arriving ? "arrival_time" : "check_out_time", { time: time.time, rest })
          : { text, kind: "unclear", words: [] },
      ];
    }
  }

  const subjects = AUTOPILOT_SUBJECTS.filter((s) => SUBJECTS[s].words.matches(bare, languages));
  const hidden = new Set(subjects.flatMap((s) => SUBJECTS[s].hides ?? []));
  const things = subjects.filter((s) => !hidden.has(s));
  // "a coffee machine in the kitchen": the kitchen is where, not what
  const elsewhere = things.filter((s) => !PLACES.has(s));
  const asked = elsewhere.length > 0 && SOMEWHERE.matches(bare, languages) ? elsewhere : things;
  const topics = TOPICS.filter(([, l]) => l.matches(bare, languages)).map(([t]) => t);

  const found: About[] = [
    ...asked.map((s) => ({ topic: SUBJECTS[s].topic, subject: s })),
    ...topics.map((topic) => ({ topic, subject: null })),
  ];
  const about = found.filter((f) => !covered(f, found, bare, languages));
  const is = (l: Lexeme) => l.matches(bare, languages);
  const cost = is(COST);
  const distance = !cost && is(DISTANCE);
  const code = is(CODE);
  const wantsOf = (f: About): Wants => {
    if (cost) return "cost";
    if (distance) return "distance";
    if (FREE_TOPICS.has(f.topic)) return f.topic === "door" && code ? "code" : "open";
    if (is(WHEN) || STARTS_WITH_WHEN.test(bare)) return "time";
    if (f.topic === "wifi") return !is(WIFI_DETAILS) && !is(OPEN_QUESTION) ? "exists" : "open";
    if (code) return "code";
    if (f.subject && is(HOW)) return "how";
    return is(OPEN_QUESTION) ? "open" : "exists";
  };

  // "do we have to pay anything when we arrive?" is about money, not about the time
  if (cost && about.length > 0 && about.every((f) => FREE_TOPICS.has(f.topic))) {
    return [{ text, kind: "person", topic: "price" }];
  }

  if (about.length > 0) {
    const known = [
      ...about.map((f) => (f.subject ? SUBJECTS[f.subject].words : lexemeOf(f.topic))),
      // the general word of a subject's own topic: "any tips for restaurants?"
      ...about.flatMap((f) => (f.subject && f.topic !== "amenities" ? [lexemeOf(f.topic)] : [])),
      ...(about.some((f) => f.topic === "amenities") ? [SUBJECTS.kitchen.words] : []),
      ...(is(HOW) ? [HOW_WORDS] : []),
      ...(cost ? [COST] : []),
      ...(distance ? [DISTANCE] : []),
      ...(code ? [CODE] : []),
      WHEN,
      EXISTS_WORDS,
    ];
    const rest = restOf(bare, languages, known);
    // the code of the gate or the safe is not the code of the door, and somebody who asks
    // where the lockbox is wants a text with a lockbox in it
    const named = [
      ...(code ? [CODE_PLACES] : []),
      ...(about.some((f) => f.topic === "door") ? [KEY_PLACES] : []),
    ];
    rest.push(
      ...bare
        .split(" ")
        .filter((w) => named.some((l) => l.knows(w, languages)) && !rest.includes(w)),
    );
    const praise = is(PRAISE);
    const short = bare.split(" ").length <= 4 && rest.length === 0 && !praise;
    const byCar = rest.length === 0 && about[0]!.topic === "parking" && is(BY_CAR);
    if (asking || short || byCar) {
      return about.map((f) => ask(text, f.topic, { subject: f.subject, wants: wantsOf(f), rest }));
    }
    if (praise && !is(WISH) && restOf(bare, languages, [...known, TALK, PRAISE]).length === 0) {
      return [{ text, kind: "talk", thanks: true, left: false }];
    }
    return [{ text, kind: "unclear", words: rest }];
  }

  // "…, is it free?", "…, and what is the code?" are about whatever the sentence before was
  // but "how much is a night?" after "is there parking?" is not about the parking
  const { before } = context;
  const elsewhereCost = cost && is(THE_STAY);
  if (before && !elsewhereCost && (cost || distance || (code && CODED.has(before.topic)))) {
    const lexeme = cost ? COST : distance ? DISTANCE : CODE;
    if (restOf(bare, languages, [lexeme, EXISTS_WORDS]).length === 0) {
      return [ask(text, before.topic, { subject: before.subject, wants: wantsOf(before) })];
    }
  }
  if (cost) return [{ text, kind: "person", topic: "price" }];

  if (asking) return [{ text, kind: "unclear", words: restOf(bare, languages, []) }];
  if (left) {
    const rest = restOf(bare, languages, [LEFT, TALK]);
    if (rest.length === 0) return [{ text, kind: "talk", thanks: false, left: true }];
  }
  const thanks = THANKS.matches(words, languages);
  const rest = [
    ...restOf(withoutOrigin(words, clause, languages), languages, [TALK]),
    // "hello smelly flat": only a capital letter makes a name of a word that is not known
    ...(name && !thanks && !typedAsName(clause, name) ? [name] : []),
  ];
  const signed = clause.lastLine && rest.length > 0 && isSignature(clause, context);
  // "Thank you Ana", but not "thanks for nothing"
  const named =
    rest.length > 0 && THANKED.test(words) && !rest.some((w) => isMeaningful(w, languages));
  // "I would like to book your flat" has no unknown word in it, and is no small talk
  const wish = !thanks && WISH.matches(words, languages);
  return (rest.length === 0 && !wish) || signed || named
    ? [{ text, kind: "talk", thanks, left: false }]
    : [{ text, kind: "unclear", words: rest }];
}

interface About {
  topic: AutopilotTopic;
  subject: AutopilotSubject | null;
}

/** A thank-you or a goodbye with one or two words after it, which can only be a name. */
const THANKED =
  /^(?:(?:thanks|thank you|thx|merci|merci beaucoup|gracias|muchas gracias|obrigad[oa]|muito obrigad[oa]|شكرا) \S+|(?:(?:best|kind|warm) )?(?:regards|cheers|cordialement|saludos|un saludo|cumprimentos|um abraco|تحياتي) \S+(?: \S+)?)$/u;
/** "When does the pool close?", but not "where do we leave the keys when we go?". */
const STARTS_WITH_WHEN =
  /^(?:(?:and|also|but|et|y|e|hi|hello|bonjour|hola|ola) )*(?:when|quand|cuando|quando|متي)(?= |$)/u;

const PLACES = new Set<AutopilotSubject>(["kitchen", "balcony", "garden"]);
const SOMEWHERE = new Lexeme({
  en: "(in|on|inside|at) (the |our |your )?(kitchen|balcony|terrace|patio|garden|backyard)",
  fr: "(dans|sur|a) (la |le |l |notre )?(cuisine|balcon|terrasse|jardin)",
  es: "(en|de) (la |el |nuestra )?(cocina|balcon|terraza|jardin)",
  pt: "(na|no|da|do) (cozinha|varanda|terraco|jardim|quintal)",
  ar: "(في|على) (المطبخ|الشرفة|البلكونة|التراس|الحديقة)",
});
/** Things that have a code of their own. */
const CODED = new Set<AutopilotTopic>(["door", "wifi", "parking"]);
/** Nothing here has a price, so a question about money is about something else. */
const FREE_TOPICS = new Set<AutopilotTopic>([
  "check_in_time",
  "check_out_time",
  "door",
  "address",
  "leaving",
  "stay",
  "emergency_contact",
]);
const SAYS_TIME =
  /(?:^| )(?:time|times|hour|hours|heure|heures|horaire\S*|hora|horas|horario\S*|وقت|ساعه|موعد|متي)(?= |$)/u;

const lexemeOf = (topic: AutopilotTopic): Lexeme =>
  TOPICS.find(([t]) => t === topic)?.[1] ?? NOTHING;

/** Keeps the narrower of two readings: the check-in time says all of "when do we get the keys". */
function covered(
  f: About,
  all: readonly About[],
  words: string,
  languages: readonly AutopilotLanguage[],
): boolean {
  if (f.subject) return false;
  const has = (topic: AutopilotTopic) => all.some((o) => o.topic === topic);
  // "do you recommend a restaurant?", "do the rules allow dogs?"
  if (all.some((o) => o.subject && o.topic === f.topic)) return true;
  if (f.topic === "local_tips" && all.some((o) => o.subject)) return true;
  // "when does the bus leave?" is the bus's time, not ours
  if ((f.topic === "check_in_time" || f.topic === "check_out_time") && all.some((o) => o.subject)) {
    return !/(?:^| )(?:check in|checkin|check out|checkout)(?= |$)/u.test(words);
  }
  // "where do we leave the keys when we leave?"
  if (f.topic === "check_out_time" && has("leaving")) return !SAYS_TIME.test(words);
  // "what time can we get the keys", "where do we leave the keys", "the code of the garage"
  if (f.topic === "door") {
    const code = CODE.matches(words, languages);
    return has("leaving") || (code ? has("parking") || has("wifi") : has("check_in_time"));
  }
  return false;
}

/** "We are from Berlin": where somebody is from is never a question about the flat. */
function withoutOrigin(
  words: string,
  clause: Clause,
  languages: readonly AutopilotLanguage[],
): string {
  const list = words.split(" ");
  return list
    .filter((w, i) => {
      const after = /^(?:from|de|desde|da|do|من)$/u.test(list[i - 1] ?? "");
      return !(
        after &&
        // a place has a capital letter; what follows "un appartement de" may be an insult
        typedAsName(clause, w) &&
        !COMMON.knows(w, languages) &&
        !isMeaningful(w, languages)
      );
    })
    .join(" ");
}

/** What stands between two names, or beside the name of a family. */
const BETWEEN_NAMES = /^(?:and|the|family|et|famille|la|y|familia|e|a|و|عائله)$/u;
const A_FAMILY = /(?:^| )(?:family|famille|familia|عائله)(?= |$)/u;

/**
 * Names on the last line of a message, and nothing else. A line in a language this message is
 * not in looks much the same ("O apartamento está sujo" under a Spanish question), so every
 * word has to be typed as a name, and one word alone needs a "thank you" before it or to be
 * what the guest is called.
 */
function isSignature(clause: Clause, { languages, guest, closed }: Context): boolean {
  const list = clause.words.split(" ");
  const names = list.filter((w) => !BETWEEN_NAMES.test(w) && !CLOSING.knows(w, languages));
  if (names.length === 0 || names.length > 3) return false;
  const known = (w: string) => COMMON.knows(w, languages) || isMeaningful(w, languages);
  const own = guest === null ? null : stem(guest);
  if (own !== null && names.length === 1 && names[0] === own) return true;
  const ends = closed || CLOSING.matches(clause.words, languages) || A_FAMILY.test(clause.words);
  return names.every(
    (w) => !known(w) && (typedAsName(clause, w) || (ends && /^\p{Script=Arabic}+$/u.test(w))),
  )
    ? ends || names.length > 1
    : false;
}

/** Faces and hands that say thank you; any other picture is for a person. */
const HAPPY = new Set("👍👌🙏😊🙂😀😃😄😁☺🤗😍🥰❤♥💛💙🎉✅👏😎😉🌞☀✨🥳");
/** Spaces, skin tones and the invisible joiners between them. */
const isGlue = (c: string): boolean =>
  /\s/u.test(c) || (c >= "\u{1F3FB}" && c <= "\u{1F3FF}") || c === "\u200D" || c === "\uFE0F";
const isHappy = (text: string): boolean => [...text].every((c) => HAPPY.has(c) || isGlue(c));

/** What a guest's messages say, one reading per sentence, and the language they are in. */
export function readMessages(
  messages: ReadonlyArray<{ text: string }>,
  guestLanguage: string | null,
  guestFirstName: string | null = null,
): { readings: Reading[]; language: string | null } {
  const whole = messages.map((m) => m.text).join("\n");
  const given = (guestLanguage ?? "").slice(0, 2).toLowerCase() || null;
  const language = languageOf(whole, given) ?? given;
  const languages: readonly AutopilotLanguage[] = isLanguage(language)
    ? language === "en"
      ? ["en"]
      : [language, "en"]
    : AUTOPILOT_LANGUAGES;

  const readings: Reading[] = [];
  let before: Context["before"] = null;
  for (const message of messages) {
    const clauses = clausesOf(message.text);
    if (clauses.length === 0 && message.text.trim() !== "") {
      // no words at all: a lone "?" says nothing new, a smile says thank you
      if (/^[?!.\s؟]+$/u.test(message.text)) continue;
      readings.push(
        isHappy(message.text.trim())
          ? { text: message.text.trim(), kind: "talk", thanks: true, left: false }
          : { text: message.text.trim(), kind: "unclear", words: [] },
      );
    }
    for (const [i, clause] of clauses.entries()) {
      // "We are bringing our dog, is that ok?"
      const isTag = (c: Clause | undefined) =>
        c?.question === true && TAG.whole(c.words, languages);
      if (i > 0 && isTag(clause)) continue;
      if (isTag(clauses[i + 1])) clause.question = true;
      const last = clauses[i - 1]?.words ?? "";
      const closed = THANKS.matches(last, languages) || CLOSING.matches(last, languages);
      const found = readClause(clause, { languages, before, guest: guestFirstName, closed });
      readings.push(...found);
      const about = found.find((r) => r.kind === "ask");
      if (about?.kind === "ask") before = { topic: about.topic, subject: about.subject };
    }
  }
  // a lone "?" is somebody waiting
  if (readings.length === 0 && whole.trim() !== "") {
    readings.push({ text: whole.trim(), kind: "unclear", words: [] });
  }
  return { readings, language };
}

const RANK: Record<GuestIssue["severity"], number> = { normal: 0, high: 1, urgent: 2 };

/** The maintenance issue behind "the shower is leaking", from the guest's own words. */
export function issueIn(readings: readonly Reading[]): GuestIssue | null {
  let worst: GuestIssue | null = null;
  for (const r of readings) {
    if (r.kind !== "person" || (r.topic !== "broken" && r.topic !== "emergency")) continue;
    const words = clausesOf(r.text)
      .map((c) => c.words)
      .join(" ");
    const any = AUTOPILOT_LANGUAGES;
    const category = ISSUES.find(([, l]) => l.matches(words, any))?.[0] ?? "general";
    const severity =
      r.topic === "emergency" || URGENT.matches(words, any)
        ? "urgent"
        : HIGH.matches(words, any)
          ? "high"
          : "normal";
    if (!worst || RANK[severity] > RANK[worst.severity])
      worst = { category, severity, text: r.text };
  }
  return worst;
}

/** What a guest asked about, whether or not it can be answered: the look-back counts these. */
export const personTopicsIn = (readings: readonly Reading[]): PersonTopic[] =>
  readings.flatMap((r) => (r.kind === "person" ? [r.topic] : []));
