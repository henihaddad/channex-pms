import { describe, expect, it } from "vitest";
import { follow, shortName, type News, type NoticeKind, type Unseen } from "./index.js";

const news = (kind: NoticeKind, facts: News["facts"] = {}): News => ({
  kind,
  subjectId: "x",
  facts,
  propertyId: "p",
  urgent: false,
  key: "k",
  atMs: 0,
  only: null,
  by: null,
});
const unseen = (kind: NoticeKind, over: Partial<Unseen> = {}): Unseen => ({
  id: kind,
  kind,
  subjectId: "x",
  facts: {},
  reached: false,
  ...over,
});
const at = (from: string) => ({ date: "2027-01-08", from, to: "15:00" });

describe("news about something that is still unseen", () => {
  it("takes the place of what it follows, and of nothing else", () => {
    expect(
      follow(news("message_new"), [
        unseen("message_new"),
        unseen("message_waiting"),
        unseen("message_new", { id: "other", subjectId: "y" }),
        unseen("booking_new"),
      ]),
    ).toMatchObject({ tell: { kind: "message_new" }, instead: ["message_new", "message_waiting"] });
    expect(follow(news("request_ending"), [unseen("request_new")]).instead).toEqual([
      "request_new",
    ]);
    // a change does not say that the booking is new
    expect(follow(news("booking_changed"), [unseen("booking_new")]).instead).toEqual([]);
  });

  it("keeps saying that a clean is new until the person knows it", () => {
    const moved = follow(news("clean_changed", { clean: at("12:00"), wasClean: at("11:00") }), [
      unseen("clean_given", { facts: { clean: at("11:00") } }),
    ]);
    expect(moved.tell).toMatchObject({ kind: "clean_given", facts: { clean: at("12:00") } });
    expect(moved.tell!.facts.wasClean).toBeUndefined();
    expect(moved.instead).toEqual(["clean_given"]);
  });

  it("says nothing when a clean came and went, or moved there and back, unheard", () => {
    const gone = news("clean_gone", { clean: at("11:00"), why: "taken" });
    expect(follow(gone, [unseen("clean_given")])).toEqual({ tell: null, instead: ["clean_given"] });
    // it was on their phone: they have to know that it went
    expect(follow(gone, [unseen("clean_given", { reached: true })]).tell).toBe(gone);

    const twice = (to: string) =>
      follow(news("clean_changed", { clean: at(to), wasClean: at("12:00") }), [
        unseen("clean_changed", { facts: { clean: at("12:00"), wasClean: at("11:00") } }),
      ]);
    expect(twice("11:00")).toEqual({ tell: null, instead: ["clean_changed"] });
    expect(twice("13:00").tell!.facts).toEqual({ clean: at("13:00"), wasClean: at("11:00") });
  });
});

describe("a name on a screen others may see", () => {
  it("is the first name and an initial, where a script has initials", () => {
    expect(shortName("Camille Laurent")).toBe("Camille L.");
    expect(shortName("  María del Carmen  López ")).toBe("María L.");
    expect(shortName("Camille")).toBe("Camille");
    expect(shortName("ليلى العلوي")).toBe("ليلى العلوي");
    expect(shortName("佐藤 健")).toBe("佐藤 健");
    expect(shortName("")).toBe("");
  });
});
