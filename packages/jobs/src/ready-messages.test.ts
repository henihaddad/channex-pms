import {
  AUTOPILOT_LANGUAGES,
  byCharacter,
  promotionalWarnings,
  TEMPLATE_VARIABLES,
  variablesIn,
} from "@pms/core";
import type { ListingWords } from "@pms/db";
import { describe, expect, it } from "vitest";
import { previewText } from "./message-preview.js";
import { READY_MESSAGES, readyMessage } from "./ready-messages.js";

const how = { today: "2026-10-01", appUrl: "https://pms.example" };
const bare: ListingWords = {
  propertyId: "p",
  title: "Chiado Loft",
  timezone: "Europe/Lisbon",
  currency: "EUR",
  property: { name: "Chiado Loft" },
  guides: [],
  doorCodes: true,
};
const written: ListingWords = {
  ...bare,
  property: {
    name: "Chiado Loft",
    address: "Rua Garrett 12, 1200-203 Lisboa",
    check_in_time: "15:00",
    check_out_time: "11:00",
    contact_phone: "+351 210 000 000",
  },
  guides: [
    {
      propertyId: "p",
      locale: "en",
      published: true,
      updatedAt: null,
      sections: [
        { kind: "arrival", body: "About arrival." },
        { kind: "parking", body: "About parking." },
        { kind: "departure", body: "About leaving." },
        { kind: "wifi", body: "", fields: { name: "loft", password: "sardinha" } },
      ],
    },
  ],
};
const says = (body: string, l: ListingWords | null, language: string) => {
  const r = previewText(body, l, { ...how, language });
  return { ...r, text: r.pieces.map((p) => p.text).join("") };
};

describe("ready-made messages (spec 09 §9.5a)", () => {
  const all = AUTOPILOT_LANGUAGES.flatMap((language) =>
    READY_MESSAGES.map(({ key }) => ({ language, key, body: readyMessage(language, key) })),
  );

  it("use what a template may use, the same in every language, and sell nothing", () => {
    for (const { language, key, body } of all) {
      const used = variablesIn(body);
      for (const v of used) expect(TEMPLATE_VARIABLES).toContain(v);
      expect([...used].sort(byCharacter), `${language} ${key}`).toEqual(
        [...variablesIn(readyMessage("en", key))].sort(byCharacter),
      );
      expect(promotionalWarnings(body), `${language} ${key}`).toEqual([]);
      expect(body.split("[[").length).toBe(body.split("]]").length);
    }
  });

  it("can always be sent: what a listing does not say is left out, without a hole", () => {
    for (const { language, key, body } of all) {
      const least = says(body, bare, language);
      expect(least.missing, `${language} ${key}`).toEqual([]);
      expect(least.text).not.toMatch(/\{\{|\[\[|\n\n\n| {2}|^\s|\s$/);
      const most = says(body, written, language);
      expect([most.missing, most.leftOut.filter((v) => v !== "unit.access_instructions")]).toEqual([
        [],
        [],
      ]);
      expect(most.text.length).toBeGreaterThanOrEqual(least.text.length);
    }
  });

  it("read like a letter", () => {
    expect(says(readyMessage("en", "arriving"), written, "en").text).toBe(`Hello Emma,

Not long now! This is what you need for Thursday 15 October.

Address: Rua Garrett 12, 1200-203 Lisboa
Check-in: from 15:00

Getting in: About arrival.

Parking: About parking.

Around what time do you think you will arrive?`);
    expect(says(readyMessage("fr", "leaving"), bare, "fr").text).toBe(`Bonjour Camille,

Votre séjour à Chiado Loft se termine le dimanche 18 octobre.

Bon retour !`);
  });

  it("show an example of everything a template can hold, but a code nobody there gets", () => {
    const body = "{{stay.offers}} {{stay.pay}} {{booking.total}} {{access.code}}";
    expect(says(body, written, "en")).toMatchObject({
      missing: [],
      text: expect.stringContaining("€420 4829") as string,
    });
    expect(says(body, { ...written, doorCodes: false }, "en").missing).toEqual(["access.code"]);
    expect(says(body, null, "ar").missing).toEqual([]);
  });
});
