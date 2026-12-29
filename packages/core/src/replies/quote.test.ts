import { describe, expect, it } from "vitest";
import type { GuideSection, PropertyGuide } from "../guides/types.js";
import { listed, lists } from "./listed.js";
import { isListed, quoteAbout } from "./quote.js";

const guide = (sections: Partial<Record<GuideSection["kind"], string>>, locale = "en") =>
  ({
    propertyId: "p",
    locale,
    published: true,
    updatedAt: null,
    sections: Object.entries(sections).map(([kind, body]) => ({
      kind: kind as GuideSection["kind"],
      heading: null,
      body,
      fields: {},
    })),
  }) satisfies PropertyGuide;

const appliances = guide({
  amenities:
    "The hairdryer is in the drawer under the basin. The washing machine is in the bathroom. Use programme 3, it takes an hour. The iron stands in the hall cupboard.",
  parking: "There is a garage 200 m away, Garagem do Carmo, 18 € a day.",
  local_tips:
    "The bus to the beach leaves from Praça do Comércio every 20 minutes.\nPharmacy: Rua do Ouro 30, open until 22:00.",
});

describe("what the guide says about one thing (spec 09 §9.2b)", () => {
  it("is the host's own sentences about it, with what follows until the next one", () => {
    expect(quoteAbout(appliances, ["iron"], [], true)).toEqual({
      text: "The iron stands in the hall cupboard.",
      from: ["amenities"],
      missing: [],
      unsaid: [],
      locked: false,
    });
    expect(quoteAbout(appliances, ["washing_machine"], [], true).text).toBe(
      "The washing machine is in the bathroom. Use programme 3, it takes an hour.",
    );
    // in the order they were written, whichever was asked first
    expect(quoteAbout(appliances, ["iron", "hairdryer"], [], true).text).toBe(
      "The hairdryer is in the drawer under the basin. The iron stands in the hall cupboard.",
    );
  });

  it("names what is not said", () => {
    const said = quoteAbout(appliances, ["iron", "crib"], [], true);
    expect(said.missing).toEqual(["crib"]);
    expect(said.text).toBe("The iron stands in the hall cupboard.");
    expect(quoteAbout(appliances, ["pool"], ["hour"], true)).toMatchObject({
      text: "",
      missing: ["pool"],
      unsaid: ["hour"],
    });
    expect(quoteAbout(null, ["iron"], [], true)).toMatchObject({ text: "", missing: ["iron"] });
  });

  it("knows whether the price, the hour or the distance is among it", () => {
    expect(quoteAbout(appliances, ["pharmacy"], ["hour"], true).unsaid).toEqual([]);
    expect(quoteAbout(appliances, ["pharmacy"], ["distance"], true).unsaid).toEqual(["distance"]);
    expect(quoteAbout(appliances, ["public_transport"], ["price"], true).unsaid).toEqual(["price"]);
  });

  it("tells nothing of a part that is held back until shortly before the arrival", () => {
    const held: PropertyGuide = {
      ...appliances,
      sections: appliances.sections.map((s) => ({ ...s, sensitive: s.kind === "amenities" })),
    };
    expect(quoteAbout(held, ["iron"], [], false)).toMatchObject({ text: "", locked: true });
    expect(quoteAbout(held, ["iron"], [], true)).toMatchObject({ locked: false, missing: [] });
  });

  it("reads the guide in the guide's own language", () => {
    const fr = guide(
      { amenities: "Le fer à repasser est dans le placard de l’entrée. Le four chauffe vite." },
      "fr",
    );
    expect(quoteAbout(fr, ["iron"], [], true).text).toBe(
      "Le fer à repasser est dans le placard de l’entrée.",
    );
    expect(quoteAbout(fr, ["oven"], [], true).text).toBe("Le four chauffe vite.");
    // "four" in an English guide counts something
    expect(
      quoteAbout(guide({ amenities: "There are four chairs." }), ["oven"], [], true).text,
    ).toBe("");
  });

  it("tells a list from a sentence", () => {
    expect(isListed("Hairdryer")).toBe(true);
    expect(isListed("Iron, hairdryer, kettle")).toBe(true);
    expect(isListed("The iron is in the hall cupboard")).toBe(false);
    expect(isListed("Iron: hall cupboard.")).toBe(false);
  });
});

describe("what the listing says is there", () => {
  const airbnb = ["Hair dryer", "Essentials", "Elevator", "Crib", "Hot tub"];

  it("goes by the names channels and hosts use", () => {
    expect(listed(airbnb, ["hairdryer", "lift", "sheets"])).toEqual({
      has: ["hair_dryer", "lift", "linens"],
      missing: [],
    });
    expect(listed(airbnb, ["iron", "hot_tub"])).toEqual({ has: ["hot_tub"], missing: ["iron"] });
    expect(lists(airbnb, "cot")).toBe(true);
    expect(lists(airbnb, "wifi", "lift")).toBe(true);
    expect(lists([], "lift")).toBe(false);
  });

  it("says nothing about what no listing has a word for", () => {
    expect(listed(airbnb, ["pharmacy", "beach"])).toEqual({
      has: [],
      missing: ["pharmacy", "beach"],
    });
  });
});
