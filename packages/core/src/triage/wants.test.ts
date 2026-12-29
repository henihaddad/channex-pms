import { describe, expect, it } from "vitest";
import { padded } from "./notation.js";
import { tells, wantsIn } from "./wants.js";

const wants = (said: string) => wantsIn(padded(said));

describe("what a guest wants to know of a thing (spec 09 MSG-7)", () => {
  it("is how far it is, unless they only look for one nearby", () => {
    for (const said of [
      "How far is the beach?",
      "Is the beach near?",
      "Is it close to the beach?",
      "Is the car park close to the flat?",
      "Wie weit ist es zum Strand?",
    ])
      expect(wants(said), said).toEqual(["distance"]);
    for (const said of [
      "Is there parking near the flat?",
      "Do you have parking close to the flat?",
      "Are there any shops near?",
      "Y a-t-il un parking près de l’appartement ?",
    ])
      expect(wants(said), said).toEqual([]);
  });

  it("is an hour when something closes, and not when it is close", () => {
    expect(wants("When does the pool close?")).toEqual(["hour"]);
    expect(wants("Does the pool close early?")).toEqual(["hour"]);
    expect(wants("Do you know a pharmacy close to the flat?")).toEqual([]);
  });

  it("stands in the words hosts use for a way that is short", () => {
    for (const said of [
      "The car park is 200 m away.",
      "The car park is around the corner.",
      "The car park two streets away costs €14.",
      "It is 3 blocks from here.",
      "Le parking à deux rues coûte 14 €.",
      "El aparcamiento está a dos calles.",
      "O estacionamento fica a duas ruas.",
      "Il parcheggio è a due vie.",
      "Das Parkhaus ist zwei Straßen weiter.",
      "De garage is twee straten verder.",
    ])
      expect(tells("distance", said), said).toBe(true);
    for (const said of ["Street parking is free.", "There is a bus every 20 minutes."])
      expect(tells("distance", said), said).toBe(false);
  });
});
