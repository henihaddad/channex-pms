import { describe, expect, it } from "vitest";
import { shortName } from "./names.js";

describe("a guest's short name", () => {
  it.each([
    ["Emma", "Whitfield", "Emma W."],
    ["Sanne", "de Vries", "Sanne de V."],
    ["Joost", "van der Berg", "Joost van der B."],
    ["Youssef", "Ben Salah", "Youssef B."],
    ["Lucía", "Álvarez Pérez", "Lucía Á."],
    ["أميرة", "حداد", "أميرة ح."],
    ["Cher", "", "Cher"],
    ["", "Lindqvist", "Lindqvist"],
    [" ", "de  Vries", "de Vries"],
    ["", "", ""],
  ])("%s %s", (first, last, short) => {
    expect(shortName(first, last)).toBe(short);
  });
});
