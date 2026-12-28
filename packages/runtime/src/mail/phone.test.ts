import { describe, expect, it } from "vitest";
import { phoneText, type PhoneStay } from "./phone.js";

const APP = "https://pms.example";
const stay: PhoneStay = {
  home: "Chiado Loft",
  guest: "Marta Lindqvist",
  arrival: "2027-01-12",
  departure: "2027-01-15",
  channel: "AirBNB",
  totalMinor: 42_000,
  currency: "EUR",
};
/** Without direction marks, and with the spaces and dashes that differ between versions of ICU. */
const plain = (text: string) =>
  text
    .replace(/[\u2066-\u2069]/g, "")
    .replace(/\u00a0|\u202f/g, " ")
    .replace(/\s*–\s*/g, "–");

describe("what a phone shows", () => {
  it("says at a glance what happened and where, then who and when", () => {
    const en = phoneText({ kind: "booked", stay }, "en", APP);
    expect({ ...en, body: plain(en.body) }).toEqual({
      title: "New booking: Chiado Loft",
      body: "Marta Lindqvist · 12–15 Jan · 3 nights · Airbnb · €420",
      lang: "en",
      dir: "auto",
    });
    const fr = phoneText({ kind: "booked", stay }, "fr-CA", APP);
    expect(plain(fr.title)).toBe("Nouvelle réservation : Chiado Loft");
    expect(plain(fr.body)).toBe("Marta Lindqvist · 12–15 janv. · 3 nuits · Airbnb · 420 €");
    const ar = phoneText({ kind: "booked", stay }, "ar", APP);
    expect(ar.dir).toBe("rtl");
    // a Latin name keeps its own direction in the Arabic line
    expect(ar.title).toBe("حجز جديد: \u2068Chiado Loft\u2069");
    expect(plain(ar.body)).toContain("3 ليالٍ");
  });

  it("leaves out what its reader does not see: a name, an amount", () => {
    const hidden = { ...stay, guest: null, totalMinor: null };
    expect(plain(phoneText({ kind: "booked", stay: hidden }, "en", APP).body)).toBe(
      "12–15 Jan · 3 nights · Airbnb",
    );
    const gone = phoneText({ kind: "cancelled", stay }, "en", APP);
    expect(gone.title).toBe("Cancelled: Chiado Loft");
    expect(plain(gone.body)).toBe("Marta Lindqvist · 12–15 Jan · Airbnb");
  });

  it("tells the new dates and what they were", () => {
    const moved = { ...stay, departure: "2027-01-16", channel: "staff" };
    const was = { arrival: "2027-01-12", departure: "2027-01-15" };
    expect(plain(phoneText({ kind: "dates", stay: moved, was }, "en", APP).body)).toBe(
      "Marta Lindqvist · 12–16 Jan · 4 nights · Direct · €420\nbefore: 12–15 Jan",
    );
  });

  it("shows what a guest wrote, or only that they did", () => {
    const message = {
      kind: "message" as const,
      home: "Chiado Loft",
      guest: "Marta",
      text: "Hello,\n\nwhere can I   park?",
      ready: false,
    };
    expect(phoneText(message, "en", APP)).toMatchObject({
      title: "Marta · Chiado Loft",
      body: "Hello, where can I park?",
    });
    expect(phoneText({ ...message, ready: true }, "en", APP).body).toBe(
      "Hello, where can I park?\nAn answer is ready for you to send.",
    );
    expect(phoneText({ ...message, guest: null, text: null }, "en", APP)).toMatchObject({
      title: "A guest wrote: Chiado Loft",
      body: "Open the conversation to read it.",
    });
    expect(phoneText({ ...message, text: "" }, "en", APP).body).toBe("Sent a picture or a file.");
    const long = phoneText({ ...message, text: "word ".repeat(200) }, "en", APP).body;
    expect([...long].length).toBeLessThanOrEqual(180);
    expect(long.endsWith("word…")).toBe(true);
  });

  it("says a lot at once in one sentence", () => {
    const several = {
      kind: "several" as const,
      counts: { booked: 2, waiting: 3, cancelled: 1 },
      homes: ["Chiado Loft", "Baixa Rooms"],
    };
    expect(phoneText(several, "en", APP)).toMatchObject({
      title: "2 new bookings, 3 guests waiting, 1 cancellation",
      body: "Chiado Loft, Baixa Rooms",
    });
    expect(phoneText(several, "fr", APP).title).toBe(
      "2 nouvelles réservations, 3 voyageurs attendent, 1 annulation",
    );
    expect(plain(phoneText(several, "ar", APP).title)).toContain("3 ضيوف ينتظرون");
  });

  it("says what the mail about the same thing says", () => {
    const mail = {
      template: "staff_notice",
      params: { kind: "payout_failed", property: "Chiado Loft", owner: "Helena", amount: "€900" },
    };
    const shown = phoneText({ kind: "notice", mail }, "en", APP);
    expect(shown.title).not.toBe("");
    expect(shown.body).not.toContain("undefined");
    const clean = phoneText(
      {
        kind: "notice",
        mail: {
          template: "cleaner_notice",
          params: {
            kind: "task_new",
            property: "Chiado Loft",
            host: "Casa",
            date: "2027-01-15",
            from: "11:00",
            to: "14:30",
          },
        },
      },
      "pt",
      APP,
    );
    expect(clean.lang).toBe("pt");
    expect(clean.title).toContain("Chiado Loft");
  });
});
