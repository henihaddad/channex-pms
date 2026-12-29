import { Id, localToInstant, type GuestReview, type LocalDate } from "@pms/core";
import { chunks, schema, type Tx } from "@pms/db";
import { mulberry32 } from "@pms/connectivity";
import type { WebContainer } from "../container";
import { REVIEWS } from "./data";
import type { SeededStay } from "./history";
import { pick, type Rng } from "./people";
import type { PlacedProperty } from "./stays";
import type { Team } from "./team";

/**
 * What a year of guests wrote about their stay, and what Sofia answered (spec 09 §9.7). A few of the
 * last days stand in `REVIEWS` and wait for an answer; chance draws the rest from who was there.
 */

const ZONE = "Europe/Lisbon";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** One in so many guests of a channel leaves a review that is kept here, over so many days. */
const WRITES = { oneIn: 9, days: 365 };
/** Reviews of the last days are those of `REVIEWS`. */
const RECENT_DAYS = 7;
/** Airbnb takes an answer for a month; some of them were missed. */
const AIRBNB_ANSWERS = { days: 30, missed: 0.15 };
/** Airbnb asks the host about the guest as well, for two weeks: the last few are still to be written. */
const ABOUT_GUESTS_DAYS = 14;

/** Out of ten; stars are twos. */
const RATINGS: ReadonlyArray<readonly [below: number, rating: number]> = [
  ...([[0.56, 10] as const, [0.72, 9] as const, [0.89, 8] as const] as const),
  ...([[0.94, 7] as const, [0.98, 6] as const, [1, 4] as const] as const),
];
/** Whoever only gives a score writes nothing. */
const NO_WORDS = 0.14;

type Words = Readonly<Record<string, readonly string[]>>;
/** What whoever was happy writes, whatever the place. */
const HAPPY: Words = {
  en: [
    "Everything was as described, and the check-in could not have been easier.",
    "Spotless, warm and quiet at night. We would book it again tomorrow.",
    "Comfortable beds, a proper coffee machine and a host who answers within minutes.",
    "The guide we got before we arrived saved us hours. The best dinner of the trip was in it.",
    "We had three nights and wished for a week.",
    "Well equipped, and exactly where we wanted to be.",
    "A lovely welcome. Thank you for everything!",
    "Good value for the area, and the shower is fantastic.",
  ],
  de: [
    "Alles wie beschrieben, sehr sauber und ruhig. Wir kommen gern wieder.",
    "Die Ankunft war unkompliziert, und die Tipps für Restaurants waren Gold wert.",
    "Bequeme Betten, gute Dusche, schnelle Antworten. Klare Empfehlung.",
    "Wir haben uns vom ersten Moment an wohlgefühlt.",
    "Tolle Lage, alles gut zu Fuß erreichbar.",
  ],
  fr: [
    "Tout était conforme à la description, et l’arrivée s’est faite très simplement.",
    "Logement impeccable et très bien situé. Nous reviendrons avec plaisir.",
    "Un accueil chaleureux et des réponses rapides. Merci pour les bonnes adresses !",
    "Literie confortable, tout ce qu’il faut sur place, et calme la nuit.",
    "Un séjour parfait, nous serions bien restés plus longtemps.",
  ],
  es: [
    "Todo estaba muy limpio y la ubicación es perfecta.",
    "Nos respondieron siempre enseguida. Volveremos seguro.",
    "Un sitio precioso, tal como se ve en las fotos.",
    "Camas cómodas y mucha tranquilidad por la noche.",
  ],
  it: [
    "Pulitissimo, curato e in un’ottima posizione.",
    "Siamo stati benissimo. Host gentile e sempre disponibile.",
    "Tutto come nelle foto. Ci torneremo!",
  ],
  pt: [
    "Tudo impecável, da limpeza à simpatia.",
    "Ótima localização e uma casa cheia de pormenores bonitos.",
    "Fomos muito bem recebidos. Recomendamos!",
  ],
  nl: [
    "Alles was schoon en precies zoals op de foto’s.",
    "Fijne plek, goede bedden en snel antwoord op onze vragen.",
    "We hebben ervan genoten en komen graag terug.",
  ],
};
/** What was not so good. */
const BUT: Words = {
  en: [
    "The street is a little loud on a Saturday night.",
    "One more set of towels would have been good.",
    "The Wi-Fi was slow in the bedroom.",
    "It took us a while to find the door.",
  ],
  de: [
    "Nur am Samstagabend war es auf der Straße etwas laut.",
    "Das WLAN war im Schlafzimmer etwas langsam.",
  ],
  fr: [
    "Seul bémol : la rue est un peu bruyante le samedi soir.",
    "Il manquait juste quelques serviettes.",
  ],
  es: [
    "Lo único, que el wifi iba un poco lento.",
    "El sábado por la noche había algo de ruido en la calle.",
  ],
  it: ["Unico neo: un po’ di rumore in strada il sabato sera."],
  pt: ["Só o wi-fi estava um pouco lento no quarto."],
  nl: ["Alleen was het op zaterdagavond wat rumoerig op straat."],
};
/** What they say of one place, those who write in English. */
const OF_THE_PLACE: Words = {
  alfama: [
    "We heard fado through the window in the evening.",
    "The stairs are steep, but the view over the roofs is worth every one of them.",
  ],
  belem: [
    "The children did not want to leave the garden.",
    "The best custard tarts in town are five minutes away.",
  ],
  chiado: [
    "Breakfast on the terrace was our favourite hour of the day.",
    "You can walk everywhere from here.",
  ],
  principe: [
    "Small, but everything has its place.",
    "The garden next door is perfect for a coffee in the morning.",
  ],
  cascais: [
    "We watched the boats come in every evening.",
    "The walk along the marina to the beach is lovely.",
  ],
  sintra: [
    "We lit the fire on the first evening and did not want to go out any more.",
    "All you hear are birds and trees.",
  ],
  ribeira: [
    "The river is right below the window.",
    "Two floors meant we could put the children to bed and still sit together.",
  ],
  foz: [
    "A walk along the sea before breakfast, every single day.",
    "Quieter than the centre, and that is what we wanted.",
  ],
  ericeira: [
    "Room for all our boards, and a table for all of us.",
    "Two minutes to the beach: we were in the water before breakfast.",
  ],
  largo: ["The breakfast is excellent.", "The people at reception could not have been kinder."],
};
const THANKS: Words = {
  en: [
    "Thank you, {name}! It was a pleasure to have you.",
    "Thank you for the kind words, {name}. The door is open whenever you come back.",
    "That makes us very happy, {name}. Safe travels, and see you next time!",
  ],
  de: ["Vielen Dank, {name}! Es war uns eine Freude.", "Danke, {name}. Bis zum nächsten Mal!"],
  fr: [
    "Merci beaucoup, {name} ! C’était un plaisir de vous accueillir.",
    "Merci pour ces mots, {name}. Au plaisir de vous revoir !",
  ],
  es: ["¡Muchas gracias, {name}! Ha sido un placer.", "Gracias, {name}. ¡Hasta la próxima!"],
  it: ["Grazie mille, {name}! È stato un piacere."],
  pt: ["Muito obrigada, {name}! Foi um prazer recebê-los.", "Obrigada, {name}. Voltem sempre!"],
  nl: ["Hartelijk dank, {name}! Het was ons een genoegen."],
};
/** To somebody who was not altogether happy. */
const SORRY: Words = {
  en: [
    "Thank you for telling us, {name}. We have seen to it, and we hope to show you next time.",
    "Sorry about that, {name}, and thank you for saying so. It helps us to do better.",
  ],
  de: ["Danke für den Hinweis, {name}. Wir haben uns darum gekümmert."],
  fr: ["Merci de nous l’avoir dit, {name}. Nous nous en sommes occupés."],
  es: ["Gracias por decírnoslo, {name}. Ya lo hemos solucionado."],
  it: ["Grazie per avercelo detto, {name}. Abbiamo già rimediato."],
  pt: ["Obrigada por nos dizer, {name}. Já tratámos disso."],
  nl: ["Bedankt dat u het zegt, {name}. We hebben er iets aan gedaan."],
};
/** What the host says of guests on Airbnb. */
const GUESTS_WERE = [
  "Lovely guests who left everything in order. Welcome back any time.",
  "Friendly, quiet and quick to answer. We recommend them warmly.",
  "Easy to talk to and very tidy. A pleasure.",
];

const inLanguage = (words: Words, language: string): readonly string[] =>
  words[language] ?? words.en!;

interface Written {
  stay: SeededStay | undefined;
  place: PlacedProperty;
  rating: number;
  text: string;
  /** In milliseconds: when the guest wrote it, and when it was answered. */
  ms: number;
  answer: { text: string; ms: number } | null;
}

export async function seedReviews(
  c: Pick<WebContainer, "crypto">,
  tx: Tx,
  places: readonly PlacedProperty[],
  stays: readonly SeededStay[],
  { orgId, today, nowMs, team }: { orgId: string; today: LocalDate; nowMs: number; team: Team },
): Promise<number> {
  const theirs = stays.filter((s) => s.soldBy !== "direct" && !s.absent);
  const written: Written[] = [];
  for (const [key, rating, text, daysAgo, answer] of REVIEWS) {
    const place = places.find((p) => p.key === key);
    if (!place) continue;
    // whoever had left last by then
    const [stay] = theirs
      .filter((s) => s.place === place && s.from + s.nights <= -daysAgo)
      .sort((a, b) => b.from + b.nights - (a.from + a.nights));
    const ms = nowMs - daysAgo * DAY;
    // within the day, and it stands under the review
    const said = answer ? { text: answer, ms: ms + 19 * HOUR } : null;
    written.push({ ...{ stay, place, rating, text, ms }, answer: said });
  }
  written.push(...drawn(theirs, new Set(written.map((w) => w.stay)), today));

  const rows = await Promise.all(
    written.map(async (w) => ({ w, id: Id.next(), row: await rowOf(c, w, nowMs) })),
  );
  for (const some of chunks(rows))
    await tx.insert(schema.review).values(some.map(({ id, row }) => ({ ...row, id, orgId })));
  const answers = rows.flatMap(({ w, id }) =>
    w.answer ? [{ reviewId: id, body: w.answer.text, at: iso(w.answer.ms) }] : [],
  );
  for (const some of chunks(answers))
    await tx.insert(schema.reviewResponse).values(
      some.map(({ at, ...a }) => ({
        ...{ ...a, id: Id.next(), orgId, authorId: team.sofia },
        ...{ deliveryState: "sent", sentAt: at, createdAt: at },
      })),
    );
  return written.length;
}

const iso = (ms: number): string => new Date(ms).toISOString();

/** The reviews of a year, but for the last days: from every ninth guest who came through a channel. */
function drawn(
  stays: readonly SeededStay[],
  taken: ReadonlySet<SeededStay | undefined>,
  today: LocalDate,
): Written[] {
  const r = mulberry32(20261229);
  return stays.flatMap((stay) => {
    const left = -(stay.from + stay.nights);
    if (left > WRITES.days || left <= RECENT_DAYS || taken.has(stay)) return [];
    if (r() * WRITES.oneIn > 1) return [];
    const day = Math.max(RECENT_DAYS, left - 1 - Math.floor(r() * 5));
    const hour = String(8 + Math.floor(r() * 13)).padStart(2, "0");
    const ms = localToInstant(today.minusDays(day).toString(), `${hour}:24`, ZONE);
    const raw = RATINGS.find(([below]) => r() < below) ?? RATINGS[0]!;
    const stars = stay.soldBy !== "BookingCom";
    const rating = stars ? 2 * Math.ceil(raw[1] / 2) : raw[1];
    const text = r() < NO_WORDS ? "" : wordsOf(r, stay, rating);
    const missed = stay.soldBy === "AirBNB" && day > AIRBNB_ANSWERS.days;
    const answered = text !== "" && !(missed && r() < AIRBNB_ANSWERS.missed);
    const { name, language } = stay.guest;
    const answer = pick(r, inLanguage(rating > 8 ? THANKS : SORRY, language));
    const after = (2 + Math.floor(r() * 30)) * HOUR;
    return [
      {
        ...{ stay, place: stay.place, rating, text, ms },
        answer: answered ? { text: answer.replace("{name}", name), ms: ms + after } : null,
      },
    ];
  });
}

function wordsOf(r: Rng, { guest, place }: SeededStay, rating: number): string {
  const happy = pick(r, inLanguage(HAPPY, guest.language));
  if (rating < 7) return pick(r, inLanguage(BUT, guest.language));
  if (rating < 9) return `${happy} ${pick(r, inLanguage(BUT, guest.language))}`;
  // somebody who writes in a language of their own writes less of it
  const english = HAPPY[guest.language] === undefined || guest.language === "en";
  return english && r() < 0.5 ? `${happy} ${pick(r, OF_THE_PLACE[place.key]!)}` : happy;
}

async function rowOf(
  c: Pick<WebContainer, "crypto">,
  { stay, place, rating, text, ms, answer }: Written,
  nowMs: number,
): Promise<Omit<typeof schema.review.$inferInsert, "id" | "orgId">> {
  const airbnb = (stay?.soldBy ?? "AirBNB") === "AirBNB";
  const until = ms + AIRBNB_ANSWERS.days * DAY;
  const expired = airbnb && until < nowMs;
  const state = answer
    ? "responded"
    : text === ""
      ? "not_supported"
      : expired
        ? "expired"
        : "pending";
  const at = iso(ms);
  return {
    ...{ propertyId: place.id, providerReviewId: Id.next(), bookingId: stay?.bookingId ?? null },
    ...{ ota: stay?.otaName ?? "AirBNB", rating, body: text, receivedAt: at, insertedAt: at },
    guestNameEnc: stay ? await c.crypto.seal(stay.guest.name) : null,
    ...{ canRespond: state === "responded" || state === "pending", responseState: state },
    replyExpiresAt: airbnb ? iso(until) : null,
    // an answer within two days
    responseDueAt: state === "pending" ? iso(ms + 2 * DAY) : null,
    ...(airbnb && nowMs - ms > ABOUT_GUESTS_DAYS * DAY ? aboutTheGuest(ms) : {}),
    createdAt: at,
  };
}

function aboutTheGuest(
  ms: number,
): Pick<typeof schema.review.$inferInsert, "guestReview" | "guestReviewState" | "guestReviewedAt"> {
  const guestReview: GuestReview = {
    scores: [
      { category: "cleanliness", rating: 5 },
      { category: "respect_house_rules", rating: 5 },
      { category: "communication", rating: 5 },
    ],
    publicReview: GUESTS_WERE[Math.floor(ms / DAY) % GUESTS_WERE.length]!,
    isRecommended: true,
  };
  return { guestReview, guestReviewState: "sent", guestReviewedAt: iso(ms + 5 * HOUR) };
}
