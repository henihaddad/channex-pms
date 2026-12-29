import { detectIntents } from "../replies/intents.js";
import { hourSaid } from "./clock.js";
import { isName } from "./manners.js";
import { bareText, padded, type Tongue } from "./notation.js";
import {
  ADDRESS,
  ALSO_ASKS,
  ARRIVING,
  AS_LATE_AS,
  ASKING,
  COURTESY,
  GETTING_IN,
  HOURS_IN,
  HOURS_OUT,
  KEYS_BACK,
  KEYS_FROM_US,
  LACKING,
  LEAVING,
  NETWORK_CODE,
  OTHER_ADDRESS,
  PLACE_FREE,
  PROBLEMS,
  REQUESTS,
  type RequestKind,
} from "./phrases.js";
import { namesAThing, THINGS, thingsIn, type Thing } from "./things.js";
import { tokensOf } from "./tokens.js";
import type { Ask, AskKind, GuideAsk, Want } from "./types.js";
import { onlyWhether, WANT_WORDS, wantsIn } from "./wants.js";
import {
  ABOUT,
  BESIDE,
  BETWEEN_NAMES,
  FAMILY,
  ORDINARY,
  PLEASANTRIES,
  PRAISE,
  SIGNING,
  TAG,
  THE_STAY,
} from "./words.js";

/** What one sentence of a guest asks for (spec 09 §9.2a). */

const QUOTE = 200;
const cut = (s: string): string => (s.length > QUOTE ? `${s.slice(0, QUOTE - 1)}…` : s);

export interface Sentence {
  /** As the guest wrote it. */
  typed: string;
  asks: Ask[];
  /** It wants an answer, whether or not anybody knows to what. */
  asking: boolean;
  /** "Is that ok?", "is it free?": read together with the sentence before it. */
  joined?: true;
  /** Nothing but the name under a letter. */
  signature?: true;
}

interface Piece {
  typed: string;
  /** Alone on the last line of the message, with no mark behind it. */
  last: boolean;
}

/** Sentences as the guest wrote them; a line break ends one too. */
function piecesOf(message: string): Piece[] {
  const lines = message
    .split(/\n+/u)
    .map((l) => l.trim())
    .filter((l) => l !== "");
  return lines.flatMap((line, n) => {
    const said = line.split(/(?<=[.!?؟…])\s+/u);
    const alone = lines.length > 1 && n === lines.length - 1 && said.length === 1;
    return said.map((typed) => ({ typed, last: alone && !/[.!?؟…]$/u.test(typed) }));
  });
}

const marked = (sentence: string): boolean => /[?؟]/u.test(sentence);

/** Asks that make a guide question in the same sentence redundant ("can we leave bags at check-in"). */
const COVERS: Partial<Record<Exclude<AskKind, GuideAsk>, readonly GuideAsk[]>> = {
  problem: [
    "wifi",
    "arrival",
    "heating",
    "amenities",
    "house_rules",
    "departure",
    "parking",
    "local_tips",
  ],
  early_checkin: ["arrival", "departure"],
  late_checkout: ["departure", "arrival"],
  extra_night: ["departure", "arrival"],
  change_dates: ["departure", "arrival"],
  arrival_time: ["arrival"],
  hours_in: ["arrival", "departure"],
  hours_out: ["departure", "arrival"],
  luggage: ["departure", "arrival"],
  lost_item: ["departure", "arrival", "amenities", "wifi"],
  pets: ["house_rules"],
  children: ["amenities", "house_rules"],
  breakfast: ["amenities", "local_tips"],
  extra_guest: ["house_rules"],
  availability: ["arrival", "departure"],
  invoice: ["arrival"],
  service: ["amenities", "heating", "arrival", "local_tips", "departure"],
  booking: ["arrival", "departure"],
  emergency_number: ["arrival"],
};

/** The things a yes or no of the house answers. "A cot and an iron?" still asks for the iron. */
export const HOUSE_THINGS: Partial<Record<AskKind, readonly Thing[]>> = {
  pets: ["pets"],
  breakfast: ["breakfast"],
  children: ["crib", "high_chair", "children"],
  luggage: ["luggage"],
};

/** By whatever name a guest calls it: these the house says yes or no to, not a list. */
const FOR_THE_HOUSE: Partial<Record<Thing, HouseKind>> = {
  pets: "pets",
  breakfast: "breakfast",
  crib: "children",
  high_chair: "children",
  luggage: "luggage",
};
type HouseKind = "pets" | "breakfast" | "children" | "luggage";

/** A sentence that only mentions a bag, a dog or a bill is not a request for one. */
const MENTIONED: ReadonlySet<RequestKind> = new Set<RequestKind>([
  "luggage",
  "pets",
  "children",
  "breakfast",
  "invoice",
  "price",
  "availability",
  "booking",
  "emergency_number",
]);

/** What can have a price, an hour of its own, a distance or a way to use it. */
const WANTED: ReadonlySet<AskKind> = new Set<AskKind>([
  "parking",
  "amenities",
  "heating",
  "house_rules",
  "local_tips",
  "pets",
  "breakfast",
  "children",
  "luggage",
]);
/** What may be there or not. */
const WHETHER: ReadonlySet<AskKind> = new Set<AskKind>([
  "wifi",
  "parking",
  "amenities",
  "heating",
  "breakfast",
  "children",
]);
/** Where money is what they are about already. */
const ABOUT_MONEY: ReadonlySet<AskKind> = new Set<AskKind>([
  "price",
  "discount",
  "refund",
  "cancel",
  "invoice",
  "extra_night",
  "lost_item",
  "problem",
]);

const KEYS_THERE =
  / keys? in | keys? on | box | cles | llaves | chaves | chiavi | schlussel | sleutels? /u;
const DOOR_CODE =
  / (code|codes|pin|codigo|codigos|codice|codici|turcode|zugangscode|toegangscode|deurcode|الرمز|رمز|الكود|كود) /u;
/** Whoever asks one of these wants to be told how to get in, and not only the code. */
const THE_WAY =
  / (how|where|instructions?|directions|key|keys|comment|ou|cle|cles|consignes|como|donde|llave|llaves|instrucciones|onde|chave|chaves|instrucoes|come|dove|chiave|chiavi|istruzioni|wie (kommen|komme|kommt|konnen)|wo|schlussel|anleitung|hoe|waar|sleutel|sleutels|instructies|كيف|اين|وين|المفتاح|مفتاح|تعليمات) /u;
const FLIGHT = / flight | vol | vuelo | voo | volo | flug | vlucht /u;
/** The guests' own arrival or departure, said outright. */
const CHECK_IN_OR_OUT =
  / check (in|out) | checkin | checkout | (ein|aus)checken | (in|uit)checken | abreise | anreise | vertrek | depart | arrivee | salida | llegada | saida | chegada | partenza | arrivo /u;

const onlyMadeOf = (
  text: string,
  tongues: readonly Tongue[],
  ...known: ReadonlyArray<(word: string) => boolean>
): boolean =>
  bareText(text)
    .trim()
    .split(" ")
    .every(
      (w) =>
        w === "" || ORDINARY.has(w, tongues) || BESIDE.has(w, tongues) || known.some((k) => k(w)),
    );

/** What one sentence asks for. `question` when something after it says that it is one. */
export function readSentence(
  typed: string,
  tongues: readonly Tongue[],
  question = marked(typed),
): Sentence {
  const text = padded(typed);
  const quote = cut(typed);
  const lacking = LACKING.in(text);
  const asking = question || lacking || ASKING.in(text);
  const { time, ...ofTheHour } = hourSaid(typed);
  const hour: Partial<Ask> = time === undefined ? {} : { time, ...ofTheHour };
  const asks: Ask[] = [];
  const add = (kind: AskKind, more: Partial<Ask> = {}) => {
    if (!asks.some((a) => a.kind === kind)) asks.push({ kind, quote, ...more });
  };
  const kinds = () => new Set(asks.map((a) => a.kind));

  // "is it noisy at night?" is a question; "it is very noisy" is a problem
  const problem = PROBLEMS.find(
    ([kind, said]) => said.in(text) && !(question && (kind === "noise" || kind === "cleanliness")),
  )?.[0];
  if (problem) add("problem", { problem });

  for (const [kind, said] of REQUESTS) {
    if (!said.in(text)) continue;
    if (!asking && MENTIONED.has(kind)) continue;
    // "we left our keys in the box" is a goodbye, not lost property
    if (kind === "lost_item" && KEYS_THERE.test(text)) continue;
    // "not working" already says it; a cancelled flight is not a cancelled stay
    if (kind === "cancel" && FLIGHT.test(text)) continue;
    // "um wie viel Uhr" asks for the hour, not for the price
    if (kind === "price" && / wie ?viel uhr /u.test(text)) continue;
    // whom to call when something is wrong, but not while it is
    if (kind === "emergency_number" && problem) continue;
    if (kind === "early_checkin") add(kind, hour);
    else add(kind, time && kind === "late_checkout" ? { time } : {});
  }

  // "is there a number for emergencies?" asks for no favour
  if (kinds().has("emergency_number")) drop(asks, "service");

  if (time && !problem && !kinds().has("early_checkin") && !kinds().has("late_checkout")) {
    if (LEAVING.in(text)) add("late_checkout", { time });
    else if (ARRIVING.in(text)) add("arrival_time", hour);
  }

  if (asking) {
    const known = kinds();
    if (time === undefined) {
      if (HOURS_IN.in(text) && !AS_LATE_AS.in(text) && !known.has("early_checkin")) add("hours_in");
      if (HOURS_OUT.in(text) && !known.has("late_checkout") && !known.has("luggage"))
        add("hours_out");
    }
    if (ADDRESS.in(text) && !OTHER_ADDRESS.in(text) && !known.has("invoice")) add("address");
  }

  // the guide answers questions, not statements; a couple of words ("wifi?") count as one
  const few = text.trim().split(" ");
  const short = few.length <= 3 && !few.some((w) => PRAISE.has(w, tongues));
  if (asking || short) {
    addFromGuide(typed, text, tongues, asks, add);
    addWants(text, asks, add);
    if (onlyWhether(text, few.length <= 3 && onlyNames(typed, tongues)))
      for (const a of asks) if (WHETHER.has(a.kind) && !a.wants) a.exists = true;
  }
  return { typed, asks, asking };
}

/** "Hairdryer please?", "Wifi?": the name of it, and nothing that says more. */
const onlyNames = (typed: string, tongues: readonly Tongue[]): boolean =>
  tokensOf(typed).list.every(
    ({ bare }) =>
      ORDINARY.has(bare, tongues) ||
      namesAThing(bare, tongues) ||
      (["wifi", "parking", "heating"] as const).some((k) => ABOUT[k]?.has(bare, tongues)),
  );

/** The parts of the guide a sentence asks about, narrowed to the things it names. */
function addFromGuide(
  typed: string,
  text: string,
  tongues: readonly Tongue[],
  asks: Ask[],
  add: (kind: AskKind, more?: Partial<Ask>) => void,
): void {
  const back = KEYS_BACK.in(text) && !KEYS_FROM_US.in(text);
  const door = NETWORK_CODE.out(text);
  const wayIn = GETTING_IN.in(back ? KEYS_BACK.out(door) : door);
  const named = thingsIn(typed, tongues);
  const settled = new Set<Thing>();
  for (const t of named) if (FOR_THE_HOUSE[t]) add(FOR_THE_HOUSE[t]);
  for (const a of asks) {
    const own = named.filter((t) => HOUSE_THINGS[a.kind]?.includes(t));
    if (own.length === 0) continue;
    a.things = own;
    for (const t of own) settled.add(t);
  }
  const things = named.filter((t) => !settled.has(t));
  const about = detectIntents(typed).filter((k): k is GuideAsk => k !== "emergency");
  // an hour is the whole answer to a question about the hour, unless more is asked beside it:
  // "we land at 22:15, how do we get in?", "until when can we stay, and where do we leave the keys?"
  const partly = new Set<AskKind>([
    ...(wayIn ? (["arrival_time", "hours_in"] as const) : []),
    ...(ALSO_ASKS.in(text) ? (["hours_in", "hours_out"] as const) : []),
  ]);
  const covered = new Set<string>(
    asks
      .filter((a) => !partly.has(a.kind))
      .flatMap((a) => COVERS[a.kind as keyof typeof COVERS] ?? []),
  );
  // "what is the code of the Wi-Fi?": that one opens no door
  if (about.includes("wifi") && !wayIn) covered.add("arrival");
  // "when does the bus leave?": the bus's hour, not theirs
  if (things.some((t) => THINGS[t].in[0] === "local_tips") && !CHECK_IN_OR_OUT.test(text)) {
    covered.add("departure");
    if (!wayIn) covered.add("arrival");
  }
  const kinds: GuideAsk[] = about.slice(0, 2);
  // "where do we leave the keys?": how to go, and not how to get in
  if (back) {
    if (!wayIn) covered.add("arrival");
    covered.delete("departure");
    if (!kinds.includes("departure")) kinds.push("departure");
  }
  if (wayIn && !kinds.includes("arrival")) kinds.push("arrival");
  const problem = asks.some((a) => a.kind === "problem" || a.kind === "service");
  for (const t of things) {
    const kind = THINGS[t].in[0];
    if (!kinds.includes(kind)) kinds.push(kind);
    // a cot is settled by the house's own answer; the iron beside it is not
    if (!problem) covered.delete(kind);
  }
  for (const kind of kinds) {
    if (covered.has(kind)) continue;
    const here = things.filter((t) => THINGS[t].in[0] === kind);
    // "what do we do at check-out, with the bins and the dishes?" is about all of it
    const whole =
      kind === "departure" &&
      CHECK_IN_OR_OUT.test(text) &&
      !asks.some((a) => a.kind === "hours_out");
    add(kind, {
      ...(here.length > 0 && !whole ? { things: here } : {}),
      ...(kind === "arrival" && onlyTheCode(text) ? { code: true as const } : {}),
    });
  }
}

const onlyTheCode = (text: string): boolean => DOOR_CODE.test(text) && !THE_WAY.test(text);

/** When they come and go, and until when they may: asked with the words for any other hour. */
const HOURS: ReadonlySet<AskKind> = new Set<AskKind>([
  "hours_in",
  "hours_out",
  "arrival_time",
  "early_checkin",
  "late_checkout",
]);

/** What the answers have to say beside "it is there": a price, an hour, how far, how to use it. */
function addWants(
  text: string,
  asks: Ask[],
  add: (kind: AskKind, more?: Partial<Ask>) => void,
): void {
  const said = PLEASANTRIES.out(text);
  // "what time is check-in, and is there parking?": the hour is asked of the check-in
  const theirs = asks.some((a) => HOURS.has(a.kind)) && [...WANT_WORDS.hour.each(said)].length < 2;
  const wants = wantsIn(said).filter((w) => w !== "hour" || !theirs);
  const wanted = asks.filter((a) => WANTED.has(a.kind));
  if (wanted.length > 0) {
    if (wants.length > 0) for (const a of wanted) a.wants = wants;
    drop(asks, "price");
    if (!PLACE_FREE.in(text)) drop(asks, "availability");
  } else if (
    wants.includes("price") &&
    asks.length > 0 &&
    !asks.some((a) => ABOUT_MONEY.has(a.kind) || a.kind === "wifi" || a.kind === "availability")
  )
    // "do we have to pay anything when we arrive?" is about money, not about the door
    add("price");
  if (asks.some((a) => a.kind === "extra_night")) drop(asks, "availability");
}

function drop(asks: Ask[], kind: AskKind): void {
  const i = asks.findIndex((a) => a.kind === kind);
  if (i >= 0) asks.splice(i, 1);
}

/** "Is that ok?" alone, which turns the sentence before it into the question. */
const isTag = (typed: string | undefined): boolean =>
  typed !== undefined && marked(typed) && TAG.out(padded(typed)).trim() === "";

/** "Is it free?", "How far is it?", with nothing in it that says what: the thing was named before. */
function asksOn(typed: string, tongues: readonly Tongue[]): Want[] {
  const text = PLEASANTRIES.out(padded(typed));
  const wants = wantsIn(text);
  if (wants.length === 0 || !(marked(typed) || ASKING.in(text))) return [];
  const words = bareText(text).trim().split(" ");
  return !words.some((w) => THE_STAY.has(w, tongues)) &&
    onlyMadeOf(text, tongues, (w) => wants.some((want) => WANT_WORDS[want].has(w)))
    ? wants
    : [];
}

/**
 * The names under a letter: written like names, and either more than one or after a goodbye. A last
 * line in another language looks much the same, which is why every word has to be a name.
 */
function isSignature(typed: string, before: string, tongues: readonly Tongue[]): boolean {
  const { list } = tokensOf(typed);
  const names = list.filter((t) => !BETWEEN_NAMES.has(t.word));
  if (names.length === 0 || names.length > 3) return false;
  const above = padded(before);
  const closed = SIGNING.in(above) || COURTESY.in(above) || list.some((t) => FAMILY.has(t.word));
  return (
    (closed || names.length > 1) &&
    names.every((t) => isName(t, tongues) || (closed && /^\p{Script=Arabic}+$/u.test(t.typed)))
  );
}

/** Everything a guest wrote, sentence by sentence, each read with the one before it in mind. */
export function readSentences(messages: readonly string[], tongues: readonly Tongue[]): Sentence[] {
  const all = messages.flatMap(piecesOf);
  const out: Sentence[] = [];
  for (const [i, { typed, last }] of all.entries()) {
    if (last && isSignature(typed, all[i - 1]?.typed ?? "", tongues)) {
      out.push({ typed, asks: [], asking: false, signature: true });
      continue;
    }
    const before = out.filter((s) => !s.joined).at(-1);
    if (i > 0 && isTag(typed)) {
      out.push({ typed, asks: [], asking: true, joined: true });
      continue;
    }
    const about = before?.asks.filter((a) => WANTED.has(a.kind)) ?? [];
    const wants = about.length > 0 ? asksOn(typed, tongues) : [];
    if (wants.length > 0) {
      for (const a of about) {
        a.wants = [...new Set([...(a.wants ?? []), ...wants])];
        a.quote = cut(`${a.quote} ${typed}`);
      }
      out.push({ typed, asks: [], asking: true, joined: true });
      continue;
    }
    out.push(readSentence(typed, tongues, marked(typed) || isTag(all[i + 1]?.typed)));
  }
  return out;
}
