import { describe, expect, it } from "vitest";
import { GUEST_LANGUAGES, guestMoney } from "../messaging/guest-words.js";
import {
  confirmationMail,
  guestMessageMail,
  unfinishedBookingMail,
  type ConfirmationMail,
} from "./guest-mail.js";

const booked: ConfirmationMail = {
  language: "en",
  firstName: "Ada",
  place: "Harbour Loft",
  reference: "PMS-7Q2K",
  arrivalDate: "2027-06-04",
  departureDate: "2027-06-11",
  checkIn: "15:00",
  checkOut: "11:00",
  address: "Quay 3, 1000 Porto, PT",
  currency: "EUR",
  billMinor: 100_000,
  paidMinor: 30_000,
  lines: [
    { dueOn: "2027-03-01", openMinor: 0 },
    { dueOn: "2027-05-05", openMinor: 70_000 },
  ],
  onArrivalMinor: 0,
  card: null,
  online: true,
  howToPay: null,
  deposit: null,
  link: "https://pms.example/guest?token=abc",
};

describe("the letters a direct guest gets (spec 10 §10.2, §10.6)", () => {
  it("confirms a booking: when, where, what is paid and what comes next", () => {
    expect(confirmationMail(booked)).toEqual({
      subject: "Your stay at Harbour Loft is booked",
      text: [
        "Hi Ada,",
        "Your stay at Harbour Loft is booked. Your reference is PMS-7Q2K.",
        "Arrival: Friday 4 June, from 15:00\nDeparture: Friday 11 June, by 11:00\nAddress: Quay 3, 1000 Porto, PT\nPrice: €1,000\nPaid: €300",
        "€700 is due on Wednesday 5 May. You can pay it on your page, sooner if you like.",
        "Everything about your stay is on your page: what is paid, the door code when it is time, how to write to us or cancel:\nhttps://pms.example/guest?token=abc",
      ].join("\n\n"),
    });
  });

  it("says that a kept card pays the rest by itself, and leaves the other ways out", () => {
    const { text } = confirmationMail({
      ...booked,
      card: "•••• 4242",
      howToPay: "IBAN PT50 0002",
    });
    expect(text).toContain(
      "On Wednesday 5 May we take €700 from your card •••• 4242. You do not have to do anything.",
    );
    expect(text).not.toContain("IBAN");
  });

  it("gives the host's own words where no card is taken", () => {
    const { text } = confirmationMail({
      ...booked,
      online: false,
      paidMinor: 0,
      howToPay: "Bank transfer to IBAN PT50 0002\nor cash on the day.",
    });
    expect(text).toContain("€700 is due on Wednesday 5 May.");
    expect(text).toContain("How to pay:\nBank transfer to IBAN PT50 0002\nor cash on the day.");
    expect(text).not.toContain("Paid:");
    expect(text).not.toContain("on your page, sooner");
  });

  it("says what is paid on arrival, and from when a deposit can be left", () => {
    const { text } = confirmationMail({
      ...booked,
      lines: [],
      onArrivalMinor: 70_000,
      deposit: { amountMinor: 20_000, opensOn: "2027-06-02" },
    });
    expect(text).toContain("€700 is paid when you arrive.");
    expect(text).toContain("a deposit of €200 against damage");
    expect(text).toContain("from Wednesday 2 June");
  });

  it("carries a message of the host word for word, with a way to answer it", () => {
    const mail = guestMessageMail({
      language: "fr-FR",
      place: "Harbour Loft",
      body: "  La clé est sous le pot.\nÀ bientôt !  ",
      link: "https://pms.example/guest?token=abc",
    });
    expect(mail).toEqual({
      subject: "Votre séjour à Harbour Loft",
      text: "La clé est sous le pot.\nÀ bientôt !\n\nPour répondre, ouvrez votre page\u00a0:\nhttps://pms.example/guest?token=abc",
    });
    expect(guestMessageMail({ language: null, place: "X", body: "Hi", link: null }).text).toBe(
      "Hi",
    );
  });

  it.each(GUEST_LANGUAGES)("is whole in %s: every amount, day and link is there", (language) => {
    const cash = (minor: number) => guestMoney(language, minor, "EUR");
    const { subject, text } = confirmationMail({
      ...booked,
      language,
      onArrivalMinor: 1_250,
      card: "•••• 4242",
      deposit: { amountMinor: 20_000, opensOn: "2027-06-02" },
    });
    expect(subject).toContain("Harbour Loft");
    for (const part of [
      "PMS-7Q2K",
      "15:00",
      "11:00",
      "Quay 3",
      cash(100_000),
      cash(30_000),
      cash(70_000),
      cash(1_250),
      cash(20_000),
      "•••• 4242",
      booked.link,
    ])
      expect(text).toContain(part);
    const other = unfinishedBookingMail({
      ...booked,
      language,
      link: "https://pms.example/book/1",
    });
    expect(other.subject).toContain("Harbour Loft");
    expect(other.text).toContain("https://pms.example/book/1");
    for (const all of [text, other.text]) {
      expect(all).not.toMatch(/\bundefined\b|\bnull\b|\[object/);
      // no sentence starts with a small letter where the language has capitals
      for (const paragraph of all.split("\n").filter((p) => p && !p.startsWith("http")))
        expect(paragraph.charAt(0)).toBe(paragraph.charAt(0).toLocaleUpperCase(language));
    }
    if (language !== "en") expect(text).not.toContain("Arrival:");
  });
});
