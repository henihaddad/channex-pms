import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { detectIntents, normaliseQuestion } from "./intents.js";
import { sectionText } from "./service.js";
import { GUIDE_SECTIONS } from "../guides/service.js";

describe("what was asked (spec 09 §9.3)", () => {
  it("folds accents, Arabic diacritics and punctuation before matching", () => {
    expect(normaliseQuestion("Wi-Fi?!")).toBe("wi fi");
    expect(normaliseQuestion("Où se garer ?")).toBe("ou se garer");
    expect(normaliseQuestion("كَلِمَةُ المرور")).toBe("كلمه المرور");
  });

  it("keeps an Arabic word with a hamza in one piece, whichever way it was typed", () => {
    for (const [written, read] of [
      ["أين", "اين"],
      ["إلغاء", "الغاء"],
      ["الآن", "الان"],
      ["فئران", "فيران"],
      ["سؤال", "سوال"],
      ["متى", "متي"],
    ] as const)
      for (const form of ["NFC", "NFD"] as const)
        expect(normaliseQuestion(written.normalize(form))).toBe(read);
    expect(detectIntents("هل يوجد إنترنت؟")).toEqual(["wifi"]);
    expect(detectIntents("ما هي كلمة سر الواي فاي؟")).toEqual(["wifi"]);
  });

  it("recognises the question in each launch locale", () => {
    expect(detectIntents("What is the wifi password?")[0]).toBe("wifi");
    expect(detectIntents("Quel est le mot de passe du réseau ?")[0]).toBe("wifi");
    expect(detectIntents("ما هي كلمة المرور للواي فاي؟")[0]).toBe("wifi");
    expect(detectIntents("¿Dónde puedo aparcar el coche?")[0]).toBe("parking");
    expect(detectIntents("A que horas é a saída?")[0]).toBe("departure");
    expect(detectIntents("Where can I park?")[0]).toBe("parking");
    expect(detectIntents("The heating is not working")).toContain("emergency");
    expect(detectIntents("How does the hot water work?")[0]).toBe("heating");
    expect(detectIntents("Le chauffage, comment ça marche ?")[0]).toBe("heating");
    expect(detectIntents("Can you recommend a restaurant nearby?")[0]).toBe("local_tips");
    // "from when", not "to leave"
    expect(detectIntents("À partir de quand la piscine est-elle ouverte ?")).toEqual([]);
  });

  it("ranks the better-matched section first and returns nothing for small talk", () => {
    const both = detectIntents("What time is check out, and where are the bins?");
    expect(both[0]).toBe("departure");
    expect(detectIntents("Thanks, see you soon!")).toEqual([]);
    expect(detectIntents("   ")).toEqual([]);
  });

  it("only ever names a section the guide knows about", () => {
    const kinds = new Set<string>(GUIDE_SECTIONS.map((s) => s.kind));
    fc.assert(
      fc.property(fc.string({ maxLength: 60 }), (q) => {
        for (const k of detectIntents(q)) expect(kinds.has(k)).toBe(true);
      }),
      { numRuns: 300 },
    );
  });
});

describe("a guide section as the guest reads it", () => {
  const phrases = {
    greeting: "Hi Ana,",
    closing: "",
    fieldLabels: { wifi_name: "Network", wifi_password: "Password" },
  };
  it("labels the fields, keeps the manager's prose and leaves out what is empty", () => {
    const wifi = {
      kind: "wifi" as const,
      heading: null,
      body: "The router is in the hallway cupboard.",
      fields: { name: "Villa-Guest", password: " sunset2026 " },
    };
    expect(sectionText(wifi, phrases)).toBe(
      "Network: Villa-Guest\nPassword: sunset2026\nThe router is in the hallway cupboard.",
    );
    expect(sectionText({ ...wifi, fields: { name: "", password: "x" }, body: " " }, phrases)).toBe(
      "Password: x",
    );
    expect(sectionText({ ...wifi, body: "" }, { greeting: "", closing: "" })).toBe(
      "name: Villa-Guest\npassword: sunset2026",
    );
  });
});
