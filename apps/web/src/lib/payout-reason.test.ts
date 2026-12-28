import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import { payoutReason } from "./payout-reason";

const words = en.owners.payoutReasons as Record<string, string>;
const find = (key: string) => words[key.replace("payoutReasons.", "")];
const t = Object.assign(
  (key: string, v?: Record<string, string>) =>
    (find(key) ?? "").replace("{code}", v?.["code"] ?? ""),
  { has: (key: string) => find(key) !== undefined },
);

describe("why a payout failed", () => {
  it("is said in words, never as a code alone", () => {
    expect(payoutReason("never_sent", t)).toBe(words["never_sent"]);
    expect(payoutReason("account_closed", t)).toBe(words["account_closed"]);
    expect(payoutReason("payouts_not_allowed", t)).toContain("payouts_not_allowed");
    expect(payoutReason("payouts_not_allowed", t)).toMatch(/\s/);
    expect(payoutReason("other", t)).toContain("(other)");
  });

  it("keeps the sentence a provider wrote", () => {
    expect(payoutReason("Your destination account needs a bank account.", t)).toBe(
      "Your destination account needs a bank account.",
    );
  });
});
