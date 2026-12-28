import { describe, expect, it } from "vitest";
import { messageProblems, tidyTexts, type MessageDraft } from "./drafts.js";
import { READY_MADE } from "./ready-made.js";

const draft = (more: Partial<MessageDraft> = {}): MessageDraft => ({
  name: "The way",
  trigger: "before_arrival",
  texts: { en: "Hi {{guest.first_name}}, park here: {{guide.parking?}}" },
  mainLocale: "en",
  ...more,
});
const wrong = (more: Partial<MessageDraft>) => messageProblems(draft(more)).map((p) => p.what);

describe("a message somebody writes", () => {
  it("can be kept when its moment, its words and its fields make sense", () => {
    expect(messageProblems(draft())).toEqual([]);
    expect(messageProblems(draft({ offsetDays: 0, atLocalTime: "09:00" }))).toEqual([]);
    for (const m of READY_MADE)
      expect(messageProblems({ ...m, name: m.key, mainLocale: "fr" }), m.key).toEqual([]);
  });

  it("is sent back with everything that is wrong at once", () => {
    expect(wrong({ name: "  ", texts: { fr: "Bonjour" } })).toEqual(["name", "text"]);
    expect(wrong({ offsetDays: 91 })).toEqual(["days"]);
    expect(wrong({ offsetDays: -1 })).toEqual(["days"]);
    // the day they leave is not a number of days after they arrive
    expect(wrong({ trigger: "after_arrival", offsetDays: 0 })).toEqual(["days"]);
    expect(wrong({ trigger: "checked_in", offsetDays: 1, atLocalTime: "10:00" })).toEqual([
      "days",
      "time",
    ]);
    expect(wrong({ conditions: { minNights: 5, maxNights: 3 } })).toEqual(["nights"]);
    expect(wrong({ trigger: "message_outside_hours" })).toEqual(["hours"]);
    expect(wrong({ quietHours: { from: "22:00", to: "22:00" } })).toEqual(["hours"]);
  });

  it("names a field that does not exist, in the language it stands in", () => {
    expect(
      messageProblems(
        draft({ texts: { en: "Hi", de: "Hallo {{guest.vorname}}, {{guest.first_name}}" } }),
      ),
    ).toEqual([{ what: "field", field: "guest.vorname", language: "de" }]);
  });

  it("keeps no blank languages and one kind of line end", () => {
    expect(tidyTexts({ en: " Hi,\r\n\r\nyou \n", fr: " \r\n" })).toEqual({ en: "Hi,\n\nyou" });
  });
});
