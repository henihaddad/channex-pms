import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { activityKeys, AREAS, onlyLooked } from "./activity";
import en from "../messages/en.json";
import fr from "../messages/fr.json";
import ar from "../messages/ar.json";

interface Handler {
  permission?: string;
}
const handlers = JSON.parse(
  readFileSync(new URL("../../handlers.manifest.json", import.meta.url), "utf8"),
) as Handler[];
/** What the platform and the booking site write themselves. */
const OF_THEIR_OWN = [
  "org:create",
  "member:accept_invitation",
  "booking_engine:hold",
  "guest:forget",
  "tenant:payment_failed",
  "impersonation:requested",
  "impersonation:started",
  "impersonation:ended",
];
/** Never written to the log: a person's own notifications. */
const NEVER = new Set(["notification:manage_own"]);
const actions = [
  ...new Set([...handlers.flatMap((h) => (h.permission ? [h.permission] : [])), ...OF_THEIR_OWN]),
].filter((a) => !NEVER.has(a));

describe("the activity log's words", () => {
  it("has words for everything that can be done, in every language offered", () => {
    expect(actions.length).toBeGreaterThan(80);
    for (const { audit } of [en, fr, ar]) {
      const what = audit.what as Record<string, string>;
      expect(actions.filter((a) => !activityKeys(a, "").some((k) => k in what))).toEqual([]);
    }
  });

  it("files every action under one area", () => {
    const areaOf = (a: string) =>
      Object.values(AREAS).filter((l) => (l as readonly string[]).includes(a.split(":")[0]!));
    expect(actions.filter((a) => areaOf(a).length !== 1)).toEqual([]);
  });

  it("takes the closest words: this action on this kind of thing, then the action", () => {
    expect(activityKeys("org:update", "support_access")[0]).toBe("org_update__support_access");
    expect(activityKeys("tenant:reactivated", "organization").at(-1)).toBe("tenant_any");
    // a mail that brings a report, and what a place is meant to earn, are no downloads and no looks
    for (const { audit } of [en, fr, ar])
      expect(Object.keys(audit.what)).toEqual(
        expect.arrayContaining([
          activityKeys("export:execute", "report_schedule")[0],
          activityKeys("report:read_financial", "budget")[0],
          // two guests are one, a guest is not wanted back: the same right, and not the same news
          activityKeys("booking:modify", "guest_same")[0],
          activityKeys("booking:modify", "guest_welcome")[0],
          activityKeys("booking:read_pii", "guest_copy")[0],
          // a press on the page of opportunities says more than that a rule of the calendar changed
          activityKeys("ari:update_restriction", "opportunity")[0],
          activityKeys("ari:update_restriction", "opportunity_hidden")[0],
          activityKeys("ari:update_restriction", "opportunity_undone")[0],
        ]),
      );
  });

  it("knows looking from doing, and never hides who saw a door code or a card", () => {
    expect(onlyLooked("message:read", "booking")).toBe(true);
    expect(onlyLooked("booking:read_pii", "guest")).toBe(true);
    // a guest asked for their data and got it: that is something done
    expect(onlyLooked("booking:read_pii", "guest_copy")).toBe(false);
    expect(onlyLooked("access_credential:read", "access_credential")).toBe(false);
    expect(onlyLooked("booking:read_payment_instrument", "booking")).toBe(false);
    expect(onlyLooked("report:read", "alert")).toBe(false);
    expect(onlyLooked("report:read_financial", "property")).toBe(true);
    expect(onlyLooked("report:read_financial", "budget")).toBe(false);
    expect(onlyLooked("booking:modify", "booking")).toBe(false);
  });
});
