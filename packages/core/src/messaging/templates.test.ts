import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { fillIn, interpolate } from "./templates.js";
import type { TemplateContext } from "./types.js";

const stay = (guide: Record<string, string> = {}): TemplateContext => ({
  guest: { first_name: "Ana" },
  property: { name: "Chiado Loft", check_out_time: "11:00" },
  guide,
});
const text = (body: string, guide: Record<string, string> = {}) =>
  interpolate(body, stay(guide)).text;

describe("optional parts of a message (spec 09 §9.3)", () => {
  const body = `Hello {{guest.first_name}},

[[Parking: {{guide.parking}}]]

[[The Wi-Fi is {{guide.wifi_name}}, and the password is {{guide.wifi_password}}.]]

See you soon!`;

  it("stay when everything in them is known, without the brackets", () => {
    expect(text(body, { parking: "In the yard.", wifi_name: "loft", wifi_password: "sardinha" }))
      .toBe(`Hello Ana,

Parking: In the yard.

The Wi-Fi is loft, and the password is sardinha.

See you soon!`);
  });

  it("go as a whole when something is not, and leave no hole behind", () => {
    const r = fillIn(body, stay({ wifi_name: "loft" }));
    expect(r.pieces.map((p) => p.text).join("")).toBe("Hello Ana,\n\nSee you soon!");
    expect(r).toMatchObject({ missing: [], leftOut: ["guide.parking", "guide.wifi_password"] });
    expect(text(body, { parking: "In the yard." })).toBe(
      "Hello Ana,\n\nParking: In the yard.\n\nSee you soon!",
    );
  });

  it("can be a line of a list or a sentence in a line", () => {
    const list = "Address: Rua 1\n[[Phone: {{property.contact_phone}}]]\n[[Wi-Fi: {{guide.wifi}}]]";
    expect(text(`${list}\n\nBye`)).toBe("Address: Rua 1\n\nBye");
    expect(text(`${list}\nBye`)).toBe("Address: Rua 1\nBye");
    expect(text(list)).toBe("Address: Rua 1");
    expect(text("[[{{guide.wifi}}]]\n\nHello")).toBe("Hello");
    expect(text("Leave by {{property.check_out_time}}[[ or {{guide.late}}]].")).toBe(
      "Leave by 11:00.",
    );
    expect(text("You leave today. [[By {{guide.late}}.]] Goodbye!")).toBe(
      "You leave today. Goodbye!",
    );
    expect(text("You leave today. [[By {{guide.late}}.]]\n\nGoodbye!")).toBe(
      "You leave today.\n\nGoodbye!",
    );
    expect(text("Two [[{{guide.a}}]] [[{{guide.b}}]] words")).toBe("Two words");
  });

  it("do not hide a variable that stands outside of them", () => {
    const r = fillIn("The code is {{access.code}}. [[Call {{property.contact_phone}}.]]", stay());
    expect(r.missing).toEqual(["access.code"]);
    expect(r.leftOut).toEqual(["property.contact_phone"]);
    expect(r.pieces).toEqual([
      { text: "The code is " },
      { text: "{{access.code}}", variable: "access.code", open: true },
      { text: "." },
    ]);
  });

  it("need both ends: a lone bracket is what the host typed", () => {
    expect(text("[[ hello ] and ]] and [x]")).toBe(" hello ] and  and [x]");
    expect(text("a [[ b")).toBe("a [[ b");
    expect(text("a ]] b")).toBe("a ]] b");
  });

  it("change nothing else, whatever is written around them", () => {
    const word = fc.constantFrom(
      "Hello",
      "you.",
      " ",
      "\n",
      "\n\n",
      "{{guest.first_name}}",
      "{{guide.none}}",
      "{x}",
    );
    const known = fc.constantFrom("[[{{property.name}}]]", "[[plain words]]");
    const gone = fc.constantFrom("[[{{guide.none}}]]", "[[Wi-Fi: {{guide.wifi}}, ask]]");
    // without optional parts the text is the one that was written
    fc.assert(
      fc.property(fc.array(word), (words) => {
        const written = words.join("");
        const r = fillIn(written, stay());
        expect(r.pieces.map((p) => p.text).join("")).toBe(
          written.replaceAll("{{guest.first_name}}", "Ana"),
        );
        expect(r.leftOut).toEqual([]);
      }),
    );
    // parts that stay only lose their brackets
    fc.assert(
      fc.property(fc.array(fc.oneof(word, known)), (words) => {
        expect(text(words.join(""))).toBe(
          text(words.map((w) => w.replaceAll("[[", "").replaceAll("]]", "")).join("")),
        );
      }),
    );
    // parts that go take no words with them, and never leave a wider gap than there was
    fc.assert(
      fc.property(fc.array(fc.oneof(word, known, gone)), (words) => {
        const out = text(words.join(""));
        const kept = words.filter((w) => !w.includes("[[{{guide") && !w.includes("[[Wi-Fi"));
        const plain = text(kept.join(""));
        expect(out.replace(/\s+/g, "")).toBe(plain.replace(/\s+/g, ""));
        expect(out).not.toMatch(/\[\[|\]\]|\uE000/);
        const widest = (s: string) =>
          Math.max(0, ...[...s.matchAll(/\s+/g)].map((m) => m[0].split("\n").length));
        expect(widest(out)).toBeLessThanOrEqual(widest(plain) || 1);
      }),
    );
  });
});
