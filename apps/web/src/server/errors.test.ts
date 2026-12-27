import { describe, expect, it } from "vitest";
import { isMalformedId } from "./errors";

const pg = (code: string, message: string) => Object.assign(new Error(message), { code });

describe("a mistyped address", () => {
  it("is not found, however deep the driver hides the reason", () => {
    const cause = pg("22P02", 'invalid input syntax for type uuid: "nope"');
    expect(isMalformedId(cause)).toBe(true);
    expect(isMalformedId(new Error("Failed query", { cause }))).toBe(true);
  });

  it("leaves every other fault a fault", () => {
    expect(isMalformedId(pg("22P02", 'invalid input syntax for type integer: "x"'))).toBe(false);
    expect(isMalformedId(pg("23505", "duplicate key"))).toBe(false);
    expect(isMalformedId(new Error("boom"))).toBe(false);
    expect(isMalformedId("boom")).toBe(false);
  });
});
