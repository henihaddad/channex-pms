import type { Brief } from "@pms/core";
import { describe, expect, it } from "vitest";
import { BRIEF } from "./brief-copy.js";
import { renderMail } from "./compose.js";

const day: Brief = {
  day: "2026-12-28",
  since: "2026-12-27",
  needs: [
    {
      kind: "double_booking",
      n: 1,
      home: "Lagos Cliff Villa",
      day: "2027-01-12",
      path: "/reservations/double-bookings",
    },
    { kind: "waiting", n: 3, late: 1, path: "/inbox" },
    { kind: "clean", n: 2, home: "Baixa Rooms · 101", day: "2026-12-29", path: "/operations" },
  ],
  arrivals: [
    {
      home: "Chiado Loft",
      guests: 2,
      nights: 3,
      channel: "AirBNB",
      at: "16:00",
      formOpen: true,
      dueMinor: 12_050,
      currency: "EUR",
      path: "/reservations/a",
    },
    {
      home: "Alfama Terrace",
      guests: null,
      nights: 1,
      channel: "Vrbo",
      at: null,
      formOpen: false,
      dueMinor: 0,
      currency: "EUR",
      path: "/channels/calendars/b",
    },
  ],
  departures: [
    {
      home: "Garden Flat",
      guests: 4,
      nights: 5,
      channel: null,
      at: "11:00",
      formOpen: false,
      dueMinor: 5_000,
      currency: "EUR",
      path: "/reservations/c",
    },
  ],
  cleans: [
    { home: "Garden Flat", from: "11:00", to: "14:30", by: "Rosa", asked: true, path: "/t/1" },
    { home: "Baixa Rooms · 101", from: "11:00", to: null, by: null, asked: true, path: "/t/2" },
  ],
  booked: [
    {
      home: "Cascais Beach House",
      arrival: "2027-01-04",
      departure: "2027-01-09",
      channel: "BookingCom",
      totalMinor: 64_000,
      currency: "EUR",
      cancelled: false,
      path: "/reservations/d",
    },
    {
      home: "Sintra",
      arrival: "2027-01-30",
      departure: "2027-02-02",
      channel: null,
      totalMinor: 30_000,
      currency: "EUR",
      cancelled: true,
      path: "/reservations/e",
    },
  ],
  done: { answers: 2, messages: 1, nights: 24, paid: [{ currency: "EUR", amountMinor: 20_000 }] },
};
const quietDay: Brief = {
  ...day,
  needs: [],
  arrivals: [],
  departures: [],
  cleans: [],
  booked: [],
  done: { answers: 0, messages: 0, nights: 0, paid: [] },
};
const read = (locale: string, brief: Brief = day) =>
  renderMail(
    {
      to: "ana@example.com",
      template: "morning_brief",
      locale,
      params: { brief: JSON.stringify(brief), kind: "morning_brief" },
    },
    "https://pms.example",
  );
const plain = (text: string) =>
  text.replace(/[\u2068\u2069]/g, "").replace(/[\u00a0\u202f\u2009]/g, " ");

describe("the morning brief as a mail (spec 11 §11.2a)", () => {
  it("says the day in its subject and leads with what needs somebody", () => {
    const mail = read("en");
    expect(mail.subject).toBe("Today: 3 things need you, 2 arrivals, 1 departure, 2 cleans");
    expect(plain(mail.text)).toBe(
      `Monday 28 December

3 things need you. 2 arrivals, 1 departure, 2 cleans, 1 new booking, 1 cancellation.

NEEDS YOU
- Lagos Cliff Villa is booked twice
  Tue 12 Jan · somebody needs another bed
- 3 guest messages to answer
  1 has waited longer than you promise
- 2 cleans with nobody to do them
  Baixa Rooms · 101 · tomorrow

ARRIVING
- Chiado Loft
  2 guests · 3 nights · Airbnb · comes at 16:00 · check-in form not finished · €120.50 still to pay
- Alfama Terrace
  1 night · Vrbo

LEAVING
- Garden Flat
  out by 11:00 · €50 still to pay

CLEANING
- Garden Flat
  11:00 – 14:30 · Rosa
- Baixa Rooms · 101
  from 11:00 · nobody yet

BOOKINGS SINCE YESTERDAY
- Cascais Beach House
  4 – 9 Jan · Booking.com · €640
- Sintra
  cancelled · 30 Jan – 2 Feb · Direct

DONE FOR YOU SINCE YESTERDAY
- 2 questions of guests answered, in your own words
- 1 message sent by your rules
- 24 nights got another price from smart pricing
- €200 came in by card

Open Today:
https://pms.example/

This comes at the hour you chose, and only when there is something to say.

Change the hour or switch it off: https://pms.example/brief`,
    );
  });

  it("says until when a booking request can be answered", () => {
    const asked = (day: string): Brief => ({
      ...quietDay,
      needs: [
        {
          kind: "request",
          n: 1,
          home: "Alfama Terrace",
          day,
          at: "18:40",
          path: "/reservations/requests",
        },
      ],
    });
    expect(plain(read("en", asked("2026-12-28")).text)).toContain(
      "- An Airbnb request to answer\n  Alfama Terrace · today · answer by 18:40 · without an answer it lapses\n",
    );
    expect(plain(read("fr", asked("2026-12-29")).text)).toContain(
      "- Une demande Airbnb attend votre réponse\n  Alfama Terrace · demain · répondre avant 18:40 · sans réponse, elle expire\n",
    );
    expect(read("en", asked("2026-12-28")).subject).toBe("Today: 1 thing needs you");
  });

  it("links every row to where it is put right", () => {
    const { html } = read("en");
    for (const path of ["/reservations/double-bookings", "/inbox", "/operations", "/t/1", "/brief"])
      expect(html).toContain(`href="https://pms.example${path}"`);
    expect(html.match(/<a /g)).toHaveLength(3 + 2 + 1 + 2 + 2 + 2);
  });

  it("speaks French and Arabic, with the number in its own form", () => {
    const fr = read("fr");
    expect(plain(fr.subject)).toBe(
      "Aujourd’hui : 3 choses à faire, 2 arrivées, 1 départ, 2 ménages",
    );
    expect(plain(fr.text)).toContain("reste 120,50 € à payer");
    expect(fr.html).toContain('lang="fr" dir="ltr"');
    const ar = read("ar-MA");
    expect(ar.subject).toBe("اليوم: 3 أمور تنتظركم، وصولان، مغادرة واحدة، عمليتا تنظيف");
    expect(ar.html).toContain('lang="ar" dir="rtl"');
    expect(plain(ar.text)).toContain("ضيفان · 3 ليالٍ · Airbnb");
  });

  it("does not scroll for ever, and says since when after days off", () => {
    const many = {
      ...day,
      since: "2026-12-25",
      arrivals: Array.from({ length: 11 }, () => day.arrivals[1]!),
    };
    const { text } = read("en", many);
    expect(text).toContain("and 3 more: https://pms.example/reservations?view=arrivals_today");
    expect(text).toContain("BOOKINGS SINCE FRIDAY");
  });

  it("is only about news when nobody comes or waits", () => {
    const news = { ...day, needs: [], arrivals: [], departures: [], cleans: [] };
    expect(read("en", news).subject).toBe("Today: 1 new booking, 1 cancellation");
    expect(read("en", news).text).toContain("Nothing waits for you.");
  });

  it("leaves no gap in a sentence, in any language", () => {
    for (const lang of ["en", "fr", "ar"] as const) {
      const all: Brief = {
        ...day,
        needs: (Object.keys(BRIEF.en.need) as Brief["needs"][number]["kind"][]).flatMap((kind) =>
          [1, 2, 3, 12, 100].map((n) => ({
            kind,
            n,
            home: "Chiado Loft",
            site: "Holidu",
            day: "2026-12-28",
            path: "/",
          })),
        ),
      };
      const text = plain(read(lang, all).text);
      expect(text).not.toMatch(/\{|\}|undefined|null|NaN/);
      expect(text).not.toMatch(/ {2}·|· {2}|(?: · $)/m);
    }
  });
});
