import { describe, expect, it } from "vitest";
import { askedOf } from "./asked";

describe("the page a request asks for", () => {
  it("is the address in the browser, without what Next adds to fetch it", () => {
    expect(askedOf("/owners/payouts", "")).toBe("/owners/payouts");
    expect(askedOf("/calendar", "?propertyId=1&view=month")).toBe(
      "/calendar?propertyId=1&view=month",
    );
    expect(askedOf("/calendar", "?propertyId=1&_rsc=ab12")).toBe("/calendar?propertyId=1");
    expect(askedOf("/owners/payouts", "?_rsc=ab12")).toBe("/owners/payouts");
  });
});
