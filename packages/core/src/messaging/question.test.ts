import { describe, expect, it } from "vitest";
import { lastQuestion, type Said } from "./question.js";

const guest = (body: string): Said => ({ kind: "guest_message", direction: "inbound", body });
const host = (body: string): Said => ({ kind: "guest_message", direction: "outbound", body });
const note = (body: string): Said => ({ kind: "note", direction: null, body });

describe("what a guest asked last", () => {
  it("is their last message, whatever the team noted since", () => {
    expect(lastQuestion([guest("Hi"), guest("Is there parking?"), note("ask Ana")])).toBe(
      "Is there parking?",
    );
    expect(lastQuestion([guest("Is there parking?"), host("Yes")])).toBe("Is there parking?");
  });

  it("is what came with a photo", () => {
    expect(lastQuestion([guest("The boiler shows this"), guest("")])).toBe("The boiler shows this");
    expect(lastQuestion([guest("The boiler shows this"), note("again"), guest(" ")])).toBe(
      "The boiler shows this",
    );
  });

  it("is nothing when a photo follows our answer, or nobody wrote", () => {
    expect(lastQuestion([guest("Is there parking?"), host("Yes"), guest("")])).toBeNull();
    expect(lastQuestion([guest("")])).toBeNull();
    expect(lastQuestion([host("Welcome"), note("late")])).toBeNull();
    expect(lastQuestion([])).toBeNull();
  });
});
