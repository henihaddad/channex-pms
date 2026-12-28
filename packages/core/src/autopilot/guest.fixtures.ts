import type { GuideSection, PropertyGuide } from "../guides/types.js";
import {
  DEFAULT_AUTOPILOT,
  type AutopilotFacts,
  type AutopilotLanguage,
  type AutopilotPhrases,
  type AutopilotSettings,
} from "./types.js";

/** A flat with a guide in English and half of one in French. For the tests only. */
const en: GuideSection[] = [
  {
    kind: "arrival",
    body: "Take the blue door next to the bakery. Your code opens it, and the same code opens the flat on the second floor. Bags can wait in the hall cupboard from noon.",
  },
  {
    kind: "parking",
    body: "There is no private parking. The car park two streets away costs €14 a day and is open all night. Street parking is free on Sundays.",
  },
  {
    kind: "wifi",
    body: "The router is in the hall cupboard. Unplug it for ten seconds if the signal drops.",
    fields: { name: "CasaAtlantico", password: "bem-vindos-2026" },
  },
  {
    kind: "house_rules",
    body: "No parties, no smoking inside, and quiet after 22:00. Pets are welcome when you tell us first.",
  },
  {
    kind: "amenities",
    body: "The washing machine is in the bathroom, detergent is under the sink. The coffee machine takes the capsules in the blue tin.",
  },
  {
    kind: "heating",
    body: "The heating is the white remote by the sofa: press the sun, then the arrow. Hot water takes a minute to arrive.",
  },
  {
    kind: "local_tips",
    body: "For dinner, the small tavern on the corner is our favourite. The beach is 25 minutes away by train from Cais do Sodré.",
  },
  {
    kind: "departure",
    body: "Leave the towels in the bath, close the windows and pull the door shut. No key to return. Rubbish goes in the green bins across the street.",
  },
  {
    kind: "emergency",
    body: "For anything urgent in the house, call us at any hour.",
    fields: { phone: "+351 210 000 000" },
  },
];

const fr: GuideSection[] = [
  { kind: "parking", body: "Le parking à deux rues coûte 14 € par jour." },
  {
    kind: "wifi",
    body: "",
    fields: { name: "CasaAtlantico", password: "bem-vindos-2026" },
  },
];

export const guide = (locale: string, sections: GuideSection[]): PropertyGuide => ({
  propertyId: "p1",
  locale,
  sections,
  published: true,
  updatedAt: null,
});
export const GUIDES = [guide("en", en), guide("fr", fr)];

const PHRASES: Record<AutopilotLanguage, AutopilotPhrases> = Object.fromEntries(
  (["en", "fr", "es", "pt", "ar"] as const).map((l) => [
    l,
    {
      greeting: (n) => (n ? `[${l}] Hi ${n},` : `[${l}] Hi,`),
      checkIn: (t) => `Check-in from ${t}.`,
      checkOut: (t) => `Check-out by ${t}.`,
      address: (a) => `Address: ${a}`,
      code: (c) => `Door code: ${c}`,
      checkInFirst: (link) => `First the online check-in: ${link}`,
      wifiName: "Network",
      wifiPassword: "Password",
      emergencyPhone: "Call",
      has: (things) => `Yes, there is ${things.join(" and ")}.`,
      things: {
        pool: "a pool",
        hairdryer: "a hairdryer",
        iron: "an iron",
        lift: "a lift",
        air_conditioning: "air conditioning",
        wifi: "Wi-Fi",
        parking: "parking",
      },
      allowed: { pets: "Yes, pets are welcome." },
      stay: (s) => `Confirmed: ${s.arrivalDate} to ${s.departureDate}, ${s.nights} nights.`,
      arrivalNoted: (t) => `Noted, you arrive around ${t}.`,
      offer: (o, how) => {
        if (o.kind === "extra_night") return null;
        if (o.state === "closed") return `Not possible (${o.why.kind}). From ${how.standard}.`;
        const hours = o.options.map((x) => `${x.time} for ${x.minor}`).join(", ");
        return `Possible: ${hours}. ${how.page ?? "Tell us which."}`;
      },
      hello: (d) => (d ? `See you on ${d}.` : "Thank you for writing."),
      acknowledged: "We have passed this on.",
      acknowledgedUrgent: (p) => `We have passed this on. If it cannot wait, call ${p}.`,
    } satisfies AutopilotPhrases,
  ]),
) as Record<AutopilotLanguage, AutopilotPhrases>;

export const phrasesFor = (l: AutopilotLanguage): AutopilotPhrases => PHRASES[l];

export const SENDING: AutopilotSettings = { ...DEFAULT_AUTOPILOT, mode: "send" };

/** A guest in the middle of a stay, on a Tuesday at noon. */
export const during = (message: string, more: Partial<AutopilotFacts> = {}): AutopilotFacts => ({
  nowIso: "2026-07-14T11:00:00Z",
  timezone: "Europe/Lisbon",
  messages: [{ text: message }],
  guestLanguage: null,
  guestFirstName: "Marta",
  stay: { arrivalDate: "2026-07-13", departureDate: "2026-07-17", guests: 2, cancelled: false },
  property: {
    checkInTime: "15:00",
    checkOutTime: "11:00",
    address: "Rua Garrett 12, 1200-203 Lisboa",
    amenities: ["Hair dryer", "Iron", "Air conditioning", "Wifi", "Kitchen"],
  },
  guides: GUIDES,
  access: { open: true, code: "4821" },
  answeredBefore: true,
  answered: [],
  sentToday: 0,
  teamWroteAt: null,
  acknowledged: false,
  paused: false,
  ...more,
});

/** The same guest three weeks before they arrive. */
export const before = (message: string, more: Partial<AutopilotFacts> = {}): AutopilotFacts =>
  during(message, {
    stay: { arrivalDate: "2026-08-01", departureDate: "2026-08-05", guests: 2, cancelled: false },
    access: { open: false, code: "4821" },
    ...more,
  });
