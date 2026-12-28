import { cancelledLine } from "@pms/core";
import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import ar from "../messages/ar.json";
import en from "../messages/en.json";
import fr from "../messages/fr.json";
import { chargeText } from "./charge-text";

const say = (locale: string, messages: typeof en) =>
  createTranslator({
    locale,
    messages: messages as Record<string, unknown>,
    namespace: "charges",
    onError: (e) => {
      throw e;
    },
  }) as unknown as (key: string, values?: Record<string, string>) => string;

describe("a line of the bill in the reader's language", () => {
  const french = say("fr", fr as typeof en);

  it("translates what the software writes and leaves the host's words alone", () => {
    expect(chargeText("City tax", french)).toBe("Taxe de séjour");
    expect(chargeText("Late check-out, 13:00", french)).toBe("Départ tardif, 13:00");
    expect(chargeText("Panier de bienvenue × 2", french)).toBe("Panier de bienvenue × 2");
    expect(chargeText("City tax for the dog", french)).toBe("City tax for the dog");
  });

  it("says that a charge was taken off again", () => {
    expect(chargeText(cancelledLine("City tax"), french)).toContain("Taxe de séjour");
    expect(chargeText(cancelledLine("City tax"), french)).toContain("annulé");
    expect(chargeText(cancelledLine("Airport transfer"), say("en", en))).toBe(
      "Airport transfer: cancelled",
    );
  });

  it("knows every line in every language", () => {
    for (const [l, m] of [
      ["en", en],
      ["fr", fr as typeof en],
      ["ar", ar as typeof en],
    ] as const)
      for (const d of [
        "VAT",
        "City tax",
        "Cancellation fee",
        "No-show fee",
        "Early check-in, 9:00",
      ])
        expect(chargeText(d, say(l, m))).not.toBe("");
  });
});
