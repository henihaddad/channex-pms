import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { checklistFor, checklistItems, type Checklist } from "./checklists.js";

const rows = (...labels: string[]) => labels.map((label) => ({ label, requiresPhoto: false }));
const keys = (...labels: string[]) => checklistItems(rows(...labels)).map((i) => i.key);

describe("a checklist as it is kept (OPS-14)", () => {
  it("names a row after its words, in any script", () => {
    expect(keys("Beds made", "Keys in lockbox")).toEqual(["beds_made", "keys_in_lockbox"]);
    expect(keys("Lits faits", "Salle de bain nettoyée")).toEqual([
      "lits_faits",
      "salle_de_bain_nettoyée",
    ]);
    expect(new Set(keys("ترتيب الأسرّة", "تنظيف الحمّام")).size).toBe(2);
  });
  it("drops empty rows, and names one without words after its place", () => {
    expect(keys(" ", "Soap", "!!!", "soap")).toEqual(["soap", "item_2", "soap_2"]);
  });
  it("keeps the key of a row whose words were changed, also beside a new one like it", () => {
    expect(
      checklistItems([
        { label: "Beds made", requiresPhoto: false },
        { key: "beds_made", label: "Beds made with two pillows", requiresPhoto: true },
      ]),
    ).toEqual([
      { key: "beds_made_2", label: "Beds made", requiresPhoto: false },
      { key: "beds_made", label: "Beds made with two pillows", requiresPhoto: true },
    ]);
  });
  it("never gives two rows the same key", () => {
    const row = fc.record({
      key: fc.option(fc.constantFrom("a", "a_2", "b"), { nil: undefined }),
      label: fc.string({ maxLength: 6 }),
      requiresPhoto: fc.boolean(),
    });
    fc.assert(
      fc.property(fc.array(row, { maxLength: 12 }), (list) => {
        const kept = checklistItems(list).map((i) => i.key);
        expect(new Set(kept).size).toBe(kept.length);
        expect(kept.every((k) => k !== "")).toBe(true);
      }),
    );
  });
});

describe("what is ticked off in one clean", () => {
  const list = (taskType: string, propertyId: string | null, ...labels: string[]): Checklist => ({
    taskType,
    propertyId,
    items: checklistItems(rows(...labels)),
  });
  const lists = [
    list("changeover", null, "Beds", "Bins"),
    list("changeover", "villa", "Pool", "Bins"),
    list("mid_stay", null, "Towels"),
  ];
  const labels = (type: string, propertyId: string) =>
    checklistFor(lists, type, propertyId).map((i) => i.label);

  it("is one list for everything that is the whole place, plus what only this place needs", () => {
    for (const type of ["changeover", "departure", "extra", "deep"]) {
      expect(labels(type, "loft")).toEqual(["Beds", "Bins"]);
      expect(labels(type, "villa")).toEqual(["Beds", "Bins", "Pool", "Bins"]);
    }
    expect(new Set(checklistFor(lists, "departure", "villa").map((i) => i.key)).size).toBe(4);
  });
  it("is its own list where a kind has one, and nothing where nobody wrote any", () => {
    expect(labels("mid_stay", "villa")).toEqual(["Towels"]);
    expect(labels("inspection", "villa")).toEqual([]);
    expect(
      checklistFor([...lists, list("deep", null, "Oven")], "deep", "loft").map((i) => i.label),
    ).toEqual(["Oven"]);
    // a list only for departures, from before there was one for both
    expect(
      checklistFor([list("departure", null, "Keys")], "changeover", "loft").map((i) => i.label),
    ).toEqual(["Keys"]);
  });
});
