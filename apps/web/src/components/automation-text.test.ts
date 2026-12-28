import { describe, expect, it } from "vitest";
import { guardAutomation } from "@pms/core";
import { createTranslator } from "next-intl";
import ar from "../messages/ar.json";
import en from "../messages/en.json";
import fr from "../messages/fr.json";
import { runReason, type SayInbox } from "./automation-text";

const say = (locale: "en" | "fr" | "ar"): SayInbox =>
  createTranslator({
    locale,
    messages: { en, fr, ar }[locale] as typeof en,
    namespace: "inbox",
    onError: (e) => {
      throw e;
    },
  }) as unknown as SayInbox;

/** Every reason the guard gives, asked for one at a time. */
const ok: Parameters<typeof guardAutomation>[0] = {
  rule: {
    id: "r",
    version: 1,
    name: "Door code",
    trigger: "access_window",
    templateId: "t",
    enabled: true,
  },
  nowIso: "2026-10-10T10:00:00Z",
  timezone: "UTC",
  sentTodayToGuest: 0,
  sentDuringStayToGuest: 0,
  guestRepliedSinceLastAutomation: false,
  humanClosedLoop: false,
  propertyKillSwitch: false,
  accessValidFrom: "2026-10-10T09:00:00Z",
};
const refusals = [
  { ...ok, rule: { ...ok.rule, enabled: false } },
  { ...ok, propertyKillSwitch: true },
  { ...ok, guestRepliedSinceLastAutomation: true },
  { ...ok, sentTodayToGuest: 50 },
  { ...ok, sentDuringStayToGuest: 50 },
  { ...ok, accessValidFrom: null },
  { ...ok, accessValidFrom: "2026-10-12T09:00:00Z" },
];

describe("why a rule sent nothing", () => {
  it.each(["en", "fr", "ar"] as const)(
    "puts every reason of the guard into words in %s",
    (locale) => {
      for (const input of refusals) {
        const d = guardAutomation(input);
        if (d.allow) throw new Error("refused, please");
        const text = runReason(d.reason, say(locale));
        expect(text).not.toBe(d.reason);
        // requirement numbers are for the spec, not for a host
        expect(text).not.toMatch(/AUTO-|inbox\.|\{/);
      }
    },
  );

  it("names the fields that had no value, and keeps a reason it does not know", () => {
    const t = say("en");
    expect(runReason("missing variables: access.code, property.wifi_password", t)).toBe(
      "No value yet for: access.code, property.wifi_password",
    );
    expect(runReason("nothing to offer for this stay", t)).toBe(
      "The calendar left nothing to offer for this stay",
    );
    expect(runReason("the moon was full", t)).toBe("the moon was full");
    expect(runReason(null, t)).toBeNull();
  });
});
