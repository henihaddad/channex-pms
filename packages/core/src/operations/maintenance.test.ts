import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { isIssueState, ISSUE_STATES, issueStands, repairSteps } from "./maintenance.js";

const state = fc.constantFrom(...ISSUE_STATES);
const who = fc.record({
  person: fc.option(fc.uuid(), { nil: null }),
  vendor: fc.option(fc.string({ minLength: 1, maxLength: 20 }), { nil: null }),
});

describe("a repair and who it was given to (OPS-10)", () => {
  it("is assigned once somebody has it, and open again when nobody has", () => {
    const nobody = { person: null, vendor: null };
    const plumber = { person: null, vendor: "Fast Plumbing" };
    expect(issueStands("open", plumber)).toBe("assigned");
    expect(issueStands("open", { person: "p", vendor: null })).toBe("assigned");
    expect(issueStands("assigned", nobody)).toBe("open");
    expect(issueStands("in_progress", nobody)).toBe("in_progress");
    expect(issueStands("closed", plumber)).toBe("closed");
  });

  it("never says assigned to nobody, nor open while somebody has it", () => {
    fc.assert(
      fc.property(state, who, (said, givenTo) => {
        const now = issueStands(said, givenTo);
        const given = givenTo.person !== null || givenTo.vendor !== null;
        if (now === "assigned") expect(given).toBe(true);
        if (now === "open") expect(given).toBe(false);
        // saying it again changes nothing, and work that began or ended is left alone
        expect(issueStands(now, givenTo)).toBe(now);
        if (said === "in_progress" || said === "closed") expect(now).toBe(said);
      }),
    );
  });
});

describe("what the person who repairs may say", () => {
  it("only moves their job forward, and never after it is done", () => {
    for (const from of ISSUE_STATES)
      for (const to of repairSteps(from))
        expect(ISSUE_STATES.indexOf(to)).toBeGreaterThan(ISSUE_STATES.indexOf(from));
    expect(repairSteps("closed")).toEqual([]);
    expect(repairSteps("assigned")).toEqual(["in_progress", "closed"]);
  });

  it("knows a state from any other word", () => {
    expect(isIssueState("in_progress")).toBe(true);
    expect(isIssueState("done")).toBe(false);
    expect(isIssueState(null)).toBe(false);
  });
});
