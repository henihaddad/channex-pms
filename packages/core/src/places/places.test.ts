import { describe, expect, it } from "vitest";
import { findTown, hasTownCodes, townByCode } from "./index.js";

const name = (country: "IT" | "ES", text: string, hint = {}) => {
  const a = findTown(country, text, hint);
  return a.kind === "found" ? `${a.town.name} ${a.town.code}` : a.kind;
};
const names = (country: "IT" | "ES", text: string, hint = {}) => {
  const a = findTown(country, text, hint);
  return a.kind === "choose" ? a.towns.map((t) => t.name) : [];
};

describe("Italian towns", () => {
  it("knows them however they are written", () => {
    expect(name("IT", "Roma")).toBe("Roma 412058091");
    expect(name("IT", " MILANO ")).toMatch(/^Milano 403015146$/);
    expect(name("IT", "forli")).toMatch(/^Forlì \d{9}$/);
    expect(name("IT", "Forli'")).toMatch(/^Forlì \d{9}$/);
    expect(name("IT", "L’Aquila")).toMatch(/^L'Aquila \d{9}$/);
    expect(name("IT", "Reggio Calabria")).toBe("Reggio Calabria 418080063");
    expect(name("IT", "Reggio di Calabria")).toBe("Reggio Calabria 418080063");
  });

  it("asks which one when there are several", () => {
    expect(name("IT", "Castro")).toBe("choose");
    expect(name("IT", "Castro (BG)")).toMatch(/^Castro \d{9}$/);
    expect(name("IT", "Castro", { province: "LE" })).toMatch(/^Castro \d{9}$/);
    const bg = findTown("IT", "Castro, bg");
    expect(bg.kind === "found" && bg.town.province).toBe("BG");
  });

  it("offers the nearest names for a slip of the pen", () => {
    expect(names("IT", "Fierenze")).toContain("Firenze");
    expect(names("IT", "Naopli")).toContain("Napoli");
    expect(name("IT", "Xyzzy")).toBe("unknown");
    expect(name("IT", "")).toBe("unknown");
  });

  it("knows a place that was merged since only for a day before that", () => {
    // Gravedona became part of Gravedona ed Uniti on 16 February 2011
    expect(name("IT", "Gravedona", { on: "1980-05-01" })).toMatch(/^Gravedona \d{9}$/);
    expect(name("IT", "Gravedona", { on: "2020-05-01" })).not.toMatch(/^Gravedona \d{9}$/);
  });
});

describe("Spanish towns", () => {
  it("knows both names of a place, and which province the postal code says", () => {
    expect(name("ES", "madrid")).toBe("Madrid 28079");
    expect(name("ES", "La Coruña")).not.toBe("unknown");
    expect(name("ES", "A Coruña")).toBe("A Coruña 15030");
    expect(name("ES", "Alicante")).toBe(name("ES", "Alacant"));
    expect(name("ES", "Hospitalet de Llobregat")).toBe("L'Hospitalet de Llobregat 08101");
  });

  it("offers Madrid for Madird", () => {
    expect(names("ES", "Madird", { postalCode: "28001" })).toContain("Madrid");
  });
});

it("reads a picked place back", () => {
  expect(townByCode("ES", "28079")).toEqual({ name: "Madrid", code: "28079", province: null });
  expect(townByCode("IT", "412058091")).toEqual({
    name: "Roma",
    code: "412058091",
    province: "RM",
  });
  expect(townByCode("IT", "1")).toBeNull();
  expect(hasTownCodes("IT")).toBe(true);
  expect(hasTownCodes("FR")).toBe(false);
});
