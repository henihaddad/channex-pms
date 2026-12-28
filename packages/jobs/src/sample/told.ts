import type { BookingRevisionPayload, Crypto, LocalDate } from "@pms/core";
import { DrizzleOperationsRepository, rawRows, sql, type Tx } from "@pms/db";

type Customer = BookingRevisionPayload["customer"];
type RoomTerms = NonNullable<BookingRevisionPayload["rooms"][number]["meta"]>;

/** Of a stay, what decides what its guest says and on which terms it was sold. */
export interface ToldStay {
  channel: { name: string };
  /** Rooms where breakfast is served. */
  guesthouse: boolean;
  bookedOn: LocalDate;
  arrival: LocalDate;
  /** What the nights and the cleaning cost together. */
  totalMinor: number;
  language: string;
  country: string;
  children: number;
}

export interface SampleTold {
  arrivalHour?: string;
  wishes?: string[];
  home?: Pick<Customer, "address" | "company">;
  terms?: RoomTerms;
}

/** Booking.com passes a tick box on as a sentence, and what somebody typed as they typed it. */
const TICKED = [
  "You have a booker that would like free parking. (based on availability)",
  "You have a booker that would prefer a quiet room. (based on availability)",
  "You have a booker that would like twin beds. (based on availability)",
];
const TYPED: Readonly<Record<string, readonly string[]>> = {
  en: [
    "We land late, is self check-in possible?",
    "Could you leave the heating on? We arrive in the evening.",
    "My father walks with a stick, a room on the ground floor would help.",
  ],
  fr: ["Nous venons avec un petit chien, est-ce possible ?", "Une chambre calme, s’il vous plaît."],
  de: ["Wir kommen mit zwei Fahrrädern, gibt es einen Abstellplatz?"],
  es: ["Si es posible, una habitación tranquila."],
  it: ["Avremmo bisogno di un lettino per il bambino."],
  pt: ["Podemos deixar as malas antes do check-in?"],
};
const FOR_CHILDREN = "A cot for our youngest, please.";
const HOURS = ["15:30", "16:00", "17:15", "18:00", "20:30", "22:00", "23:30"];
const PROMOTIONS = ["Genius", "Early 2027 Deal", "Limited-time Deal"];
/** Where somebody who travels for work wants the invoice: street, postcode, city, company, number. */
const WORKPLACES: Readonly<Record<string, readonly [string, string, string, string, string]>> = {
  DE: ["Lindenstraße 5", "10969", "Berlin", "Brückner Planung GmbH", "DE123456789"],
  ES: ["Calle de las Huertas 21", "28014", "Madrid", "Taller Vega SL", "ESB12345678"],
  FR: ["14 rue des Martyrs", "75009", "Paris", "Atelier Duval SARL", "FR12345678901"],
  GB: ["7 Harbour Lane", "BS1 4RW", "Bristol", "Harbour Lane Design Ltd", "GB123456789"],
  IE: ["3 Camden Row", "D08 XY12", "Dublin", "Camden Row Works Ltd", "IE1234567T"],
  IT: ["Via Solferino 9", "20121", "Milano", "Studio Marin Srl", "IT12345678901"],
  NL: ["Keizersgracht 40", "1015 CR", "Amsterdam", "Van Dam Advies BV", "NL123456789B01"],
  NO: ["Storgata 12", "0184", "Oslo", "Fjellheim Consulting AS", "NO123456789MVA"],
  SE: ["Hornsgatan 8", "118 20", "Stockholm", "Lindgård Studio AB", "SE123456789001"],
};

/**
 * What the guests of the sample told their channel. The same one always says the same: it depends
 * on where they stand in the list, `i`, and nothing else is drawn for it.
 */
export function sampleTold(s: ToldStay, i: number): SampleTold {
  const at = <T>(all: readonly T[], step = 1): T => all[Math.floor(i / step) % all.length]!;
  const typed = s.children > 0 ? FOR_CHILDREN : at(TYPED[s.language] ?? TYPED.en!, 3);
  const says = (every: number, ...wishes: string[]) => (i % every === 0 ? { wishes } : {});
  if (s.channel.name === "Booking.com")
    return {
      ...(i % 2 === 0 ? { arrivalHour: at(HOURS, 2) } : {}),
      ...(i % 5 < 2 ? { wishes: i % 5 === 0 ? [at(TICKED, 5), typed] : [at(TICKED, 5)] } : {}),
      ...(i % 6 === 0 ? workplace(s.country) : {}),
      terms: {
        mealPlan: s.guesthouse
          ? "Breakfast is included in the room rate."
          : "No meal is included in this room rate.",
        ...(i % 3 === 0 ? { promotions: [at(PROMOTIONS, 3)] } : {}),
        cancelling: cancelling(s, i % 4 === 0),
      },
    };
  if (s.channel.name === "Expedia")
    return {
      ...says(1, at(["1 Double Bed", "2 Single Beds"], 2) + " · Non-Smoking"),
      terms: {
        paymentInstruction:
          "Expedia collected payment from the traveler. Do not charge the traveler for the room.",
      },
    };
  if (s.channel.name === "direct")
    return { ...(i % 2 === 0 ? { arrivalHour: at(HOURS, 3) } : {}), ...says(3, typed) };
  if (s.channel.name === "Vrbo") return says(4, typed);
  // Airbnb leaves such things to the conversation
  return {};
}

function workplace(country: string): Pick<SampleTold, "home"> {
  const [line, postcode, city, name, number] = WORKPLACES[country] ?? [];
  if (!line || !postcode || !city || !name || !number) return {};
  return {
    home: { address: { line, postcode, city }, company: { name, number, numberKind: "VAT" } },
  };
}

/** Free until five days before, or never. */
function cancelling(s: ToldStay, never: boolean): NonNullable<RoomTerms["cancelling"]> {
  const from = s.arrival.minusDays(5);
  const all = { amountMinor: s.totalMinor };
  if (never || !from.isAfter(s.bookedOn)) return [{ from: s.bookedOn.toString(), ...all }];
  return [
    { from: s.bookedOn.toString(), amountMinor: 0 },
    { from: from.toString(), ...all },
  ];
}

/** What some of them write on the arrival form, days later. */
const ON_THE_FORM = [
  "Is there a supermarket that is open on Sunday?",
  "We would love a tip for dinner nearby.",
  "One of us does not eat gluten.",
];

/**
 * Two in three of the guests who arrive this week filled in the arrival form, one in four of them
 * wrote something on it; and the team passed on to the cleaners what they have to prepare.
 */
export async function sampleForms(
  tx: Tx,
  deps: { crypto: Pick<Crypto, "seal"> },
  orgId: string,
  at: { userId: string; today: LocalDate; filledIn: string },
): Promise<void> {
  const until = at.today.plusDays(7).toString();
  const written = await Promise.all(ON_THE_FORM.map((text) => deps.crypto.seal(text)));
  // counted in the order they arrive, so that every portfolio has some of each
  await tx.execute(sql`insert into pre_checkin (booking_id, org_id, guests, preferences_enc, completed_at)
    select x.id, ${orgId}, x.guest_names, case when x.n % 4 = 0 then (${sql.param(written)}::text[])[1 + (x.n / 4) % ${written.length}] end, ${at.filledIn}
    from (select b.id, r.guest_names, (row_number() over (order by b.arrival_date, b.id))::int - 1 as n
      from booking b join booking_room r on r.booking_id = b.id
      where b.org_id = ${orgId} and b.status <> 'cancelled' and b.arrival_date between ${at.today.toString()} and ${until}) x
    where x.n % 3 < 2`);
  // whoever fills it in says when they come
  await tx.execute(sql`update booking b
    set arrival_hour = (array['15:00', '16:30', '18:00', '19:15', '21:00'])[1 + abs(hashtext(b.id::text)) % 5]
    from pre_checkin f where f.booking_id = b.id and b.org_id = ${orgId} and b.arrival_hour is null`);

  const ops = new DrizzleOperationsRepository(tx, orgId);
  const next = await rawRows<{ id: string; children: number }>(
    tx,
    sql`select b.id, (r.occupancy->>'children')::int as children from booking b join booking_room r on r.booking_id = b.id
        where b.org_id = ${orgId} and b.status <> 'cancelled' and b.arrival_date between ${at.today.toString()} and ${until}
        order by b.arrival_date, b.id`,
  );
  for (const [i, b] of next.entries())
    if (b.children > 0 || i < 3)
      await ops.addNote({
        ...{ subjectType: "booking", subjectId: b.id, authorId: at.userId, readers: "cleaners" },
        body:
          b.children > 0
            ? "They come with a small child: please put the cot in the big bedroom."
            : "They rang and asked for two more towels each, please.",
      });
}
