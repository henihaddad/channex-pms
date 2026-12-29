import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { channelKey } from "../pricing/defaults.js";
import { moneyTalk, providerCode } from "./capabilities.js";
import { assertSendable, hasLeft, toOutbound, NoteNeverSentError } from "./guard.js";
import {
  answeredWithin,
  firstResponseDue,
  matchesView,
  medianFirstResponseMinutes,
  slaState,
} from "./sla.js";
import {
  fieldsOf,
  interpolate,
  isTemplateField,
  pickLanguage,
  TEMPLATE_FIELDS,
  textWarnings,
  writtenFor,
} from "./templates.js";
import { parseInquiry } from "./inquiry.js";
import { givenName } from "./names.js";
import type { GuestMessage, InternalNote, Thread } from "./types.js";

const guest: GuestMessage = {
  kind: "guest_message",
  threadId: "t",
  direction: "outbound",
  authorType: "staff",
  authorId: "u",
  body: "hi",
  sentAt: "2026-10-01T10:00:00Z",
  providerMessageId: null,
  deliveryState: "queued",
};
const note: InternalNote = {
  kind: "note",
  threadId: "t",
  authorId: "u",
  body: "guest is difficult",
  sentAt: "2026-10-01T10:00:00Z",
};

describe("MSG-6: notes never reach a provider", () => {
  it("refuses a note at runtime and only converts outbound guest messages", () => {
    expect(() => assertSendable(note)).toThrow(NoteNeverSentError);
    expect(() => toOutbound({ ...guest, direction: "inbound" })).toThrow(/outbound/);
    expect(toOutbound(guest, ["a1"])).toEqual({ threadId: "t", body: "hi", attachmentIds: ["a1"] });
    // structurally: a note has no direction and no deliveryState; a JSON object pretending to be a message must carry kind
    expect(() =>
      assertSendable({ ...note, direction: "outbound" } as unknown as InternalNote),
    ).toThrow(NoteNeverSentError);
  });
});

describe("a reply that waits", () => {
  it("is out once it is on its way, and not before", () => {
    const out = ["queued", "sent", "failed", "received", null].filter((deliveryState) =>
      hasLeft({ deliveryState }),
    );
    expect(out).toHaveLength(5);
    expect(hasLeft({ deliveryState: "scheduled" })).toBe(false);
    expect(hasLeft({ deliveryState: "held" })).toBe(false);
  });
});

describe("SLA and views (spec 09 §9.1, §9.4)", () => {
  const base: Thread = {
    id: "t",
    propertyId: "p",
    provider: "booking_com",
    bookingId: "b",
    guestId: "g",
    kind: "booking",
    state: "open",
    unreadCount: 1,
    lastMessageAt: "2026-10-01T10:00:00Z",
    lastInboundAt: "2026-10-01T10:00:00Z",
    lastOutboundAt: null,
    firstResponseDueAt: "2026-10-01T10:30:00Z",
    assigneeId: null,
    snoozedUntil: null,
    tags: [],
    guestLanguage: "pt",
  };
  it("needs reply until staff answers; breaches after the deadline; business hours defer the deadline", () => {
    expect(slaState(base, "2026-10-01T10:10:00Z")).toEqual({
      needsReply: true,
      dueAt: "2026-10-01T10:30:00Z",
      remainingMinutes: 20,
      breached: false,
    });
    expect(slaState(base, "2026-10-01T11:00:00Z").breached).toBe(true);
    expect(
      slaState({ ...base, lastOutboundAt: "2026-10-01T10:05:00Z" }, "2026-10-01T11:00:00Z")
        .needsReply,
    ).toBe(false);
    expect(firstResponseDue("2026-10-01T10:00:00Z")).toBe("2026-10-01T10:30:00.000Z");
    expect(
      firstResponseDue("2026-10-01T22:00:00Z", undefined, {
        from: "09:00",
        to: "18:00",
        timezone: "UTC",
      }),
    ).toBe("2026-10-02T09:30:00.000Z");
  });
  it("views", () => {
    const now = "2026-10-01T10:10:00Z";
    expect(matchesView(base, "needs_reply", { nowIso: now, userId: "u" })).toBe(true);
    // ten minutes in, twenty to go: they wait, but nobody is late yet
    expect(matchesView(base, "breaching_sla", { nowIso: now, userId: "u" })).toBe(false);
    const late = { nowIso: "2026-10-01T10:31:00Z", userId: "u" };
    expect(matchesView(base, "breaching_sla", late)).toBe(true);
    expect(
      matchesView({ ...base, snoozedUntil: "2026-10-02T00:00:00Z" }, "breaching_sla", late),
    ).toBe(false);
    expect(matchesView(base, "unassigned", { nowIso: now, userId: "u" })).toBe(true);
    expect(
      matchesView({ ...base, assigneeId: "u" }, "assigned_to_me", { nowIso: now, userId: "u" }),
    ).toBe(true);
    expect(
      matchesView({ ...base, snoozedUntil: "2026-10-02T00:00:00Z" }, "needs_reply", {
        nowIso: now,
        userId: "u",
      }),
    ).toBe(false);
    expect(
      matchesView({ ...base, snoozedUntil: "2026-10-02T00:00:00Z" }, "snoozed", {
        nowIso: now,
        userId: "u",
      }),
    ).toBe(true);
    expect(
      matchesView({ ...base, kind: "inquiry", bookingId: null }, "inquiries", {
        nowIso: now,
        userId: "u",
      }),
    ).toBe(true);
    expect(
      matchesView(base, "arriving", {
        nowIso: now,
        userId: "u",
        arrivalDate: "2026-10-02",
        arrivalWindow: { from: "2026-10-01", to: "2026-10-02" },
      }),
    ).toBe(true);
    expect(
      medianFirstResponseMinutes([
        { inboundAt: "2026-10-01T10:00:00Z", repliedAt: "2026-10-01T10:10:00Z" },
        { inboundAt: "2026-10-01T11:00:00Z", repliedAt: "2026-10-01T11:30:00Z" },
        { inboundAt: "2026-10-01T12:00:00Z", repliedAt: null },
      ]),
    ).toBe(20);
    expect(
      medianFirstResponseMinutes([{ inboundAt: "2026-10-01T12:00:00Z", repliedAt: null }]),
    ).toBeNull();
  });

  it("counts a guest who still waits only once the time to answer is over", () => {
    const asked = (repliedAt: string | null) => ({ inboundAt: "2026-10-01T10:00:00Z", repliedAt });
    const pairs = [asked("2026-10-01T10:20:00Z"), asked("2026-10-01T13:00:00Z"), asked(null)];
    // half an hour in, the waiting guest is not late yet
    expect(answeredWithin(pairs, 60, "2026-10-01T10:30:00Z")).toBe(1 / 2);
    expect(answeredWithin(pairs, 60, "2026-10-01T14:00:00Z")).toBe(1 / 3);
    expect(answeredWithin(pairs, 1440, "2026-10-02T09:00:00Z")).toBe(1);
    expect(answeredWithin([asked(null)], 60, "2026-10-01T10:30:00Z")).toBeNull();
  });
});

describe("templates (spec 09 §9.3)", () => {
  it("interpolates, reports missing variables, picks the guest's locale, warns on promotions (AUTO-7)", () => {
    const r = interpolate(
      "Olá {{guest.first_name}}, chegada {{booking.arrival}}, wifi {{unit.wifi_name}}",
      {
        guest: { first_name: "Ana" },
        booking: {
          arrival: "2026-10-04",
          departure: "2026-10-06",
          nights: 2,
          total: { minor: 24_000, currency: "EUR" },
          reference: "ABC",
        },
        property: { name: "Alfama" },
      },
      "pt",
    );
    expect(r.text).toBe("Olá Ana, chegada domingo, 4 de outubro de 2026, wifi {{unit.wifi_name}}");
    expect(r.missing).toEqual(["unit.wifi_name"]);
    // the single-brace form the guide editor shows works the same, and a miss is left as typed
    const single = interpolate("Hi {guest.first_name}, the Wi-Fi is {guide.wifi_name}.", {
      guest: { first_name: "Ana" },
      booking: {
        arrival: "2026-10-04",
        departure: "2026-10-06",
        nights: 2,
        total: { minor: 24_000, currency: "EUR" },
        reference: "ABC",
      },
      property: { name: "Alfama" },
    });
    expect(single.text).toBe("Hi Ana, the Wi-Fi is {guide.wifi_name}.");
    expect(single.missing).toEqual(["guide.wifi_name"]);
    // a day, an hour and an amount are written the way the template's language writes them
    const at = {
      timezone: "Europe/Lisbon",
      guest: { first_name: "Ana" },
      booking: {
        arrival: "2026-10-04",
        departure: "2026-10-06",
        nights: 2,
        total: { minor: 24_050, currency: "EUR" },
        balance: { minor: 12_000, currency: "JPY" },
        reference: "ABC",
      },
      property: { name: "Alfama" },
      access: { valid_from: "2026-10-04 14:00:00+00" },
    };
    const told = "{booking.arrival} | {access.valid_from} | {booking.total} | {booking.balance}";
    expect(interpolate(told, at, "en").text).toMatch(
      /^Sunday,? 4 October 2026 \| Sunday,? 4 October 2026 at 15:00 \| €240\.50 \| JP¥12,000$/,
    );
    expect(interpolate(told, at, "de").text.replace(/\s/g, " ")).toBe(
      "Sonntag, 4. Oktober 2026 | Sonntag, 4. Oktober 2026 um 15:00 | 240,50 € | 12.000 ¥",
    );
    // a language code Intl does not know is no reason to lose the message
    expect(interpolate("{booking.nights} {booking.arrival}", at, "x_!").text).toMatch(/^2 Sunday/);
    // a brace that is not a variable is left alone
    expect(interpolate("{not a var} and {x}", { guest: {} } as never).text).toBe(
      "{not a var} and {x}",
    );
  });

  it("leaves out the line of a field that is marked “if any” and has no value", () => {
    const place = {
      guest: { first_name: "Ana" },
      property: { name: "Alfama", check_in_time: "15:00" },
      unit: { wifi_name: "alfama-guest" },
    };
    const body = [
      "Hi {{guest.first_name}},",
      "",
      "Check-in is from {{property.check_in_time}}.",
      "Parking: {{guide.parking?}}",
      "",
      "Wi-Fi: {{unit.wifi_name?}}, password {{ unit.wifi_password ? }}",
      "",
      "See you soon",
    ].join("\r\n");
    // a line that would be half empty goes as a whole, and no gap is left where it stood
    expect(interpolate(body, place)).toEqual({
      text: "Hi Ana,\n\nCheck-in is from 15:00.\n\nSee you soon",
      missing: [],
    });
    const full = { ...place, unit: { ...place.unit, wifi_password: "saudade" } };
    expect(interpolate(body, full).text).toContain("Wi-Fi: alfama-guest, password saudade");
    // needed in one place is needed
    expect(fieldsOf("{{guide.parking?}} {{guide.parking}} {guest.first_name}")).toEqual([
      { name: "guide.parking", optional: false },
      { name: "guest.first_name", optional: false },
    ]);
    expect(isTemplateField("guide.parking")).toBe(true);
    expect(isTemplateField("unit.wifi")).toBe(false);
    expect(TEMPLATE_FIELDS.guide).not.toContain("guide.wifi_password");
  });

  it("greets a guest a channel gives no name for, in any language", () => {
    const nobody = { guest: { first_name: "" }, property: { name: "Alfama" } };
    for (const [body, said] of [
      ["Hi {{guest.first_name}},\nwelcome", "Hi,\nwelcome"],
      ["Hola, {guest.first_name}:", "Hola:"],
      ["مرحبًا {{guest.first_name}}،", "مرحبًا،"],
      ["Dear {{guest.first_name}} {{guest.last_name}},", "Dear,"],
    ] as const)
      expect(interpolate(body, nobody)).toEqual({ text: said, missing: [] });
  });

  it("writes in the guest's language, in English for a stranger, in the host's when nothing is known", () => {
    expect(pickLanguage(["fr", "en", "pt"], "pt-PT", "fr")).toBe("pt");
    expect(pickLanguage(["fr", "en"], "de", "fr")).toBe("en");
    expect(pickLanguage(["fr", "pt"], "de", "fr")).toBe("fr");
    expect(pickLanguage(["fr", "en"], null, "fr")).toBe("fr");
    // several languages: the best of them that it was written in
    expect(pickLanguage(["en", "fr", "de"], ["pl", "de-AT", "fr"], "fr")).toBe("de");
    expect(pickLanguage(["en", "fr"], ["en-US", "fr"], "fr")).toBe("en");
    expect(pickLanguage(["en", "fr"], [], "fr")).toBe("fr");
  });

  it("warns about what a channel holds against a host (AUTO-7), in the host's language too", () => {
    expect(textWarnings("Book direct next time for 10% off with promo code SUMMER")).toEqual([
      "book_direct",
      "discount",
    ]);
    expect(textWarnings("Réservez en direct la prochaine fois : 10 % de remise !")).toEqual([
      "book_direct",
      "discount",
    ]);
    expect(textWarnings("Write to us at stay@example.com or see https://example.com")).toEqual([
      "contact",
      "link",
    ]);
    expect(textWarnings("احجزوا مباشرة في المرة القادمة")).toEqual(["book_direct"]);
    expect(textWarnings("Your door code is 1234. VAT of 6% is included. Discounted? No.")).toEqual([
      "discount",
    ]);
    expect(textWarnings("Your door code is {{access.code}}, breakfast is at 8.")).toEqual([]);
  });
});

describe("Airbnb inquiry cards (CXMSG-6)", () => {
  it("parses dates, guests and price with a 24 h deadline", () => {
    const c = parseInquiry(
      "Inquiry: 2026-11-01 to 2026-11-04, 3 guests. Total: €450 EUR",
      "2026-10-01T10:00:00Z",
    );
    expect(c).toEqual({
      checkIn: "2026-11-01",
      checkOut: "2026-11-04",
      guests: 3,
      priceText: "€450 EUR",
      kind: "inquiry",
      deadline: "2026-10-02T10:00:00.000Z",
    });
    expect(
      parseInquiry("Alteration request: 2026-11-02 to 2026-11-05", "2026-10-01T10:00:00Z").kind,
    ).toBe("alteration_request");
  });
});

describe("a message as one guest gets it", () => {
  const thanks = {
    texts: {
      en: "Hi {{guest.first_name}}, {{guide.parking}}",
      fr: "Bonjour {{guest.first_name}}",
      de: " ",
    },
    mainLocale: "en",
  };
  const ctx = (language?: string) => ({
    guest: { first_name: "Ana", ...(language ? { language } : {}) },
    property: { name: "Loft" },
  });
  it("is in their language where it was written in it, and says what it lacks", () => {
    expect(writtenFor(thanks, ctx("fr"))).toEqual({
      locale: "fr",
      text: "Bonjour Ana",
      missing: [],
    });
    // German was never filled in
    expect(writtenFor(thanks, ctx("de"))).toMatchObject({
      locale: "en",
      missing: ["guide.parking"],
    });
    // nothing left to say is nothing to send
    expect(writtenFor({ texts: { en: "{{guide.parking?}}" }, mainLocale: "en" }, ctx())).toEqual({
      locale: "en",
      text: "",
      missing: ["text"],
    });
  });
});

describe("what a guest is called by", () => {
  it("is the name as people write it, or nothing", () => {
    expect(givenName("Ana", "Silva")).toBe("Ana");
    expect(givenName("CAMILLE", "LAURENT")).toBe("Camille");
    expect(givenName("marie-claire", "dupont")).toBe("Marie-Claire");
    expect(givenName("Ana Maria", "Silva")).toBe("Ana Maria");
    // the whole name in one box
    expect(givenName("Jonas Keller")).toBe("Jonas");
    expect(givenName("Jonas Keller", " ")).toBe("Jonas");
    expect(givenName("JP", "Martin")).toBe("JP");
    expect(givenName("عبد الله")).toBe("عبد الله");
    expect(givenName("Abdul Rahman")).toBe("Abdul Rahman");
    expect(givenName("O’BRIEN")).toBe("O’Brien");
    for (const nobody of [
      "",
      null,
      undefined,
      "Guest",
      "GUEST",
      "+351 912 345 678",
      "123",
      "Room 4",
    ])
      expect(givenName(nobody)).toBeNull();
  });
});

describe("providerCode", () => {
  it("treats every booking we took ourselves as direct, so its messages go by email", () => {
    for (const source of ["", "direct", "staff", "phone", "walk_in", "Website"])
      expect(providerCode(source)).toBe("direct");
    for (const source of ["offline", "BE", "booking_engine", "owner", null])
      expect(providerCode(source), String(source)).toBe("direct");
    expect(providerCode("Booking.com")).toBe("booking_com");
    expect(providerCode("AirBNB")).toBe("airbnb");
  });

  it("keeps a small channel apart, under a name of its own", () => {
    expect(providerCode("Hopper Homes")).toBe("hopper_homes");
    expect(providerCode(" Trip.com ")).toBe("trip_com");
    expect(providerCode("BookingButton")).toBe("bookingbutton");
    expect(providerCode(" ضيف ")).toBe("ضيف");
    // a code is its own code, and still says the same channel
    fc.assert(
      fc.property(fc.string(), (raw) => {
        const code = providerCode(raw);
        expect(providerCode(code)).toBe(code);
        expect(channelKey(code)).toBe(channelKey(raw));
      }),
      { numRuns: 500 },
    );
  });
});

describe("where a guest is written to about money (PAY-12)", () => {
  it("in the channel's own conversation, by mail where there is none, and never on Airbnb", () => {
    for (const otaName of [null, "direct", "staff", "phone", "walk_in", "Offline", "Website"])
      expect(moneyTalk(otaName), String(otaName)).toBe("mail");
    for (const otaName of ["Booking.com", "BookingCom", "Expedia", "Hotels.com"])
      expect(moneyTalk(otaName), otaName).toBe("conversation");
    for (const otaName of ["Vrbo", "HomeAway", "Agoda", "Hopper Homes"])
      expect(moneyTalk(otaName), otaName).toBe("mail");
    for (const otaName of ["Airbnb", "AirBNB"]) expect(moneyTalk(otaName)).toBeNull();
  });
});
