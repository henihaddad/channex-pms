import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CleanPhoto } from "@pms/db";
import {
  changeTicks,
  forgetDays,
  isWaiting,
  keepAhead,
  keepDay,
  keepRepairs,
  keptAhead,
  keptDay,
  keptRepairs,
  lineUp,
  markTaken,
  nextToSend,
  takenSoFar,
  taskPath,
  ticksPath,
  repairPath,
  withSaidNo,
  type Coming,
  type Sent,
  type Task,
} from "./kept";
import type { MyRepair } from "@/server/repairs";

const DAY = "2026-12-29";
const clean = (over: Partial<Task> = {}) =>
  ({ id: "c1", state: "assigned", progress: [], ...over }) as Task;
const repair = (over: Partial<MyRepair> = {}) => ({ id: "r1", state: "open", ...over }) as MyRepair;
const photo = (id: string, over: Partial<CleanPhoto> = {}): CleanPhoto => ({
  ...{ id, itemKey: null, issueId: null, takenAt: "2026-12-29T10:00:00.000Z" },
  ...over,
});
const update = (path: string, body: Record<string, unknown>, by = "rosa"): Sent => ({
  id: `${path}:${JSON.stringify(body)}`,
  by,
  method: "PATCH",
  path,
  body,
  at: "2026-12-29T10:00:00Z",
});

/** A browser's storage, or one that keeps nothing. */
const storage = (full = false) => {
  const kept = new Map<string, string>();
  return {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (full) throw new Error("QuotaExceededError");
      kept.set(k, v);
    },
    removeItem: (k: string) => {
      kept.delete(k);
    },
  };
};

describe.each([
  ["a browser that stores it", false],
  ["a browser that stores nothing", true],
])("what the phone keeps of a day (OPS-6), in %s", (_, full) => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", storage(full));
  });

  it("knows a step the office took, before the day was loaded again", () => {
    keepDay("rosa", DAY, [clean()], takenSoFar());
    markTaken("rosa", update(taskPath("c1"), { state: "accepted" }));
    markTaken("rosa", update(taskPath("c1"), { state: "on_site" }));
    expect(keptDay("rosa", DAY)).toMatchObject([{ id: "c1", state: "on_site" }]);
    keepRepairs("rosa", [repair()], takenSoFar());
    markTaken("rosa", update(repairPath("r1"), { state: "in_progress" }));
    expect(keptRepairs("rosa")).toMatchObject([{ id: "r1", state: "in_progress" }]);
  });

  it("is not taken back by an answer to a question asked before that step", () => {
    const since = takenSoFar();
    markTaken("rosa", update(taskPath("c1"), { state: "on_site" }));
    keepDay("rosa", DAY, [clean({ state: "accepted" })], since);
    expect(keptDay("rosa", DAY)).toMatchObject([{ state: "on_site" }]);
    // the office's word counts again once it was asked afterwards
    keepDay("rosa", DAY, [clean({ state: "assigned" })], takenSoFar());
    expect(keptDay("rosa", DAY)).toMatchObject([{ state: "assigned" }]);
  });

  it("is only its own person's", () => {
    keepDay("rosa", DAY, [clean()], takenSoFar());
    expect(keptDay("rui", DAY)).toBeNull();
    const since = takenSoFar();
    markTaken("rui", update(taskPath("c1"), { state: "on_site" }, "rui"));
    keepDay("rosa", DAY, [clean()], since);
    expect(keptDay("rosa", DAY)).toMatchObject([{ state: "assigned" }]);
  });

  it("has nothing of doors or of what the team told where an earlier version kept none of it", () => {
    keepDay("rosa", DAY, [clean()], takenSoFar());
    expect(keptDay("rosa", DAY)).toMatchObject([
      { waysIn: [], nextCode: null, expectedAt: null, told: [], photos: [], problems: [] },
    ]);
    keepRepairs("rosa", [repair()], takenSoFar());
    expect(keptRepairs("rosa")).toMatchObject([{ waysIn: [], photos: [] }]);
    // it kept a note that there was a photo, which none can be shown from
    const note = [{ ref: "data:image/jpeg;name=beds.jpg", takenAt: "2026-12-29T10:00:00Z" }];
    keepDay("rosa", DAY, [clean({ photos: note as unknown as CleanPhoto[] })], takenSoFar());
    expect(keptDay("rosa", DAY)?.[0]?.photos).toEqual([]);
  });

  it("shows photos and problems the office has not got yet, and none that was deleted again", () => {
    const day = clean({ state: "on_site", photos: [photo("p1")], problems: [] });
    keepDay("rosa", DAY, [day], takenSoFar());
    const at = taskPath("c1");
    const upload = (p: CleanPhoto): Sent => ({
      ...{ ...update(`${at}/photos`, {}), id: p.id, method: "POST", photo: p },
    });
    const ids = () => keptDay("rosa", DAY)?.[0]?.photos.map((p) => p.id);
    markTaken("rosa", {
      ...{ ...update(`${at}/problems`, { id: "i1", description: "A tap" }), method: "POST" },
    });
    markTaken("rosa", upload(photo("p2", { issueId: "i1" })));
    // the same one again, because the phone heard no answer
    markTaken("rosa", upload(photo("p2", { issueId: "i1" })));
    expect(ids()).toEqual(["p1", "p2"]);
    expect(keptDay("rosa", DAY)?.[0]?.problems).toEqual([{ id: "i1", description: "A tap" }]);
    markTaken("rosa", { ...update(`${at}/photos/p1`, {}), method: "DELETE" });
    expect(ids()).toEqual(["p2"]);
    // a clean whose id begins like this one has nothing of it
    keepDay("rosa", DAY, [clean({ id: "c10", photos: [photo("p2")] })], takenSoFar());
    markTaken("rosa", { ...update(`${at}/photos/p2`, {}), method: "DELETE" });
    expect(ids()).toEqual(["p2"]);
  });

  it("still knows that the next guest's code was set, when the page was thrown away", () => {
    const nextCode = { codeId: "k1", code: "7356", opens: "key_box", set: false };
    const day = [clean({ state: "on_site", nextCode } as Partial<Task>)];
    keepDay("rosa", DAY, day, takenSoFar());
    changeTicks("rosa", day[0]!, () => [{ key: "code:k1", done: true }]);
    expect(keptDay("rosa", DAY)).toMatchObject([{ progress: [{ key: "code:k1", done: true }] }]);
    // whoever has the phone next has not ticked anything
    keepDay("rui", DAY, day, takenSoFar());
    expect(keptDay("rui", DAY)?.[0]?.progress).toEqual([]);
  });

  it("keeps what comes in the next weeks, with a yes the office has not heard yet", () => {
    const later = (id: string) => ({ id, state: "assigned", date: "2027-01-08" }) as Coming;
    keepAhead("rosa", [later("c8"), later("c9")], takenSoFar());
    expect(keptAhead("rui")).toBeNull();
    // the office took the first yes; the second one waits for a signal
    markTaken("rosa", update(taskPath("c8"), { state: "accepted" }));
    expect(keptAhead("rosa")).toMatchObject([{ state: "accepted" }, { state: "assigned" }]);
    expect(isWaiting(taskPath("c9"))).toBe(false);
    if (full) return;
    localStorage.setItem(
      "pms.cleaner.queue",
      JSON.stringify([update(taskPath("c9"), { state: "declined", why: "At the doctor" })]),
    );
    expect(keptAhead("rosa")).toMatchObject([{ state: "accepted" }, { state: "declined" }]);
    expect(isWaiting(taskPath("c9"))).toBe(true);
  });

  it("ticks a step whose photo is ready beside what was ticked meanwhile", () => {
    keepDay("rosa", DAY, [clean({ id: "c2", state: "on_site" })], takenSoFar());
    // what the page showed when two photos were chosen, one right after the other
    const shown = keptDay("rosa", DAY)![0]!;
    const tick = (key: string) =>
      changeTicks("rosa", shown, (now) => [...now, { key, done: true }]).map((p) => p.key);
    tick("beds");
    expect(tick("bath")).toEqual(["beds", "bath"]);
    // the office said that something is still open: nothing has to be ticked again
    expect(keptDay("rosa", DAY)?.[0]?.progress.map((p) => p.key)).toEqual(["beds", "bath"]);
    // it took the clean: its own list counts from now on
    const progress = [{ key: "beds", done: true }];
    markTaken("rosa", update(taskPath("c2"), { state: "done", progress }));
    markTaken("rosa", update(taskPath("c2"), { state: "on_site" }));
    expect(keptDay("rosa", DAY)?.[0]?.progress).toEqual(progress);
  });

  it("keeps no door code after signing out, and still sends what waits", () => {
    const waits = JSON.stringify([update(taskPath("c1"), { state: "on_site" })]);
    if (!full) localStorage.setItem("pms.cleaner.queue", waits);
    keepDay("rosa", DAY, [clean()], takenSoFar());
    keepRepairs("rosa", [repair()], takenSoFar());
    keepAhead("rosa", [clean() as Coming], takenSoFar());
    forgetDays();
    expect(keptDay("rosa", DAY)).toBeNull();
    expect(keptAhead("rosa")).toBeNull();
    expect(keptRepairs("rosa")).toBeNull();
    expect(localStorage.getItem("pms.cleaner.queue")).toBe(full ? null : waits);
  });
});

describe("the order in which updates go to the office (OPS-6)", () => {
  const says = (clean: string, state: string): Sent => update(taskPath(clean), { state });
  const shows = (clean: string, id: string, over: Partial<CleanPhoto> = {}): Sent => ({
    ...{ ...update(`${taskPath(clean)}/photos`, {}), id, method: "POST", photo: photo(id, over) },
  });
  /** What goes one after the other when the office takes everything. */
  const order = (q: readonly Sent[]): Sent[] => {
    const next = nextToSend(q, new Set());
    return next ? [next, ...order(q.filter((i) => i !== next))] : [];
  };

  it("is the one they were made in, but a finished clean does not wait for photos of the home", () => {
    const [beds, home] = [shows("c1", "beds", { itemKey: "beds" }), shows("c1", "home")];
    const [there, done] = [says("c1", "on_site"), says("c1", "done")];
    expect(order([there, home, beds, done])).toEqual([there, beds, done, home]);
    // what is broken is told before it is shown
    const tap = { ...update(`${taskPath("c1")}/problems`, { id: "i1" }), method: "POST" as const };
    const wet = shows("c1", "wet", { issueId: "i1" });
    expect(order([tap, wet, done])).toEqual([tap, done, wet]);
  });

  it("sends every photo before somebody gives the clean away", () => {
    const [flood, no] = [shows("c1", "flood"), says("c1", "declined")];
    expect(order([flood, no, says("c2", "accepted")]).map((i) => i.id)).toEqual(
      [flood, no, says("c2", "accepted")].map((i) => i.id),
    );
    expect(order([shows("c2", "home"), flood, no]).map((i) => i.id)).toEqual([
      "flood",
      no.id,
      "home",
    ]);
  });

  it("holds back what is about the same clean, also below its address, and nothing else", () => {
    const q = [shows("c1", "beds", { itemKey: "beds" }), says("c1", "done"), says("c2", "done")];
    const held = new Set([taskPath("c1")]);
    expect(nextToSend(q, held)).toBe(q[2]);
    expect(nextToSend(q.slice(0, 2), held)).toBeUndefined();
    expect(nextToSend([update(repairPath("c1"), { state: "closed" })], held)).toBeDefined();
  });

  it("loses nothing and never turns two steps of one clean around", () => {
    const step = fc.record({
      clean: fc.constantFrom("c1", "c2", "c3"),
      kind: fc.constantFrom("on_site", "done", "declined", "proof", "home"),
    });
    fc.assert(
      fc.property(fc.array(step, { maxLength: 12 }), (steps) => {
        const q = steps.map(({ clean, kind }, n): Sent => {
          if (kind === "proof") return shows(clean, String(n), { itemKey: "beds" });
          if (kind === "home") return shows(clean, String(n));
          return { ...says(clean, kind), id: String(n) };
        });
        const sent = order(q);
        expect([...sent].sort((a, b) => Number(a.id) - Number(b.id))).toEqual(q);
        const ofHome = (i: Sent) => i.photo?.itemKey === null;
        for (const clean of ["c1", "c2", "c3"]) {
          const own = (rows: Sent[]) => rows.filter((i) => i.path.startsWith(taskPath(clean)));
          const steps = (rows: Sent[]) => own(rows).filter((i) => !ofHome(i));
          expect(steps(sent)).toEqual(steps(q));
          // a photo made before the clean was given away has left before that, too
          const away = own(q).findIndex((i) => i.body.state === "declined");
          if (away < 0) continue;
          const no = own(sent).indexOf(own(q)[away]!);
          for (const i of own(q).slice(0, away)) expect(own(sent).indexOf(i)).toBeLessThan(no);
        }
      }),
    );
  });
});

describe("the list as it is ticked so far (OPS-20)", () => {
  const ticked = (id: string, ...keys: string[]): Sent => ({
    ...update(ticksPath(id), { progress: keys.map((key) => ({ key, done: true })) }),
    method: "PUT",
  });
  const says = (id: string, state: string): Sent => update(taskPath(id), { state });

  it("waits once: the newest list is the whole list, and a finished clean takes it along", () => {
    const [there, one, two] = [
      says("c1", "on_site"),
      ticked("c1", "beds"),
      ticked("c1", "beds", "bath"),
    ];
    const other = ticked("c2", "beds");
    expect(lineUp([there, one, other], [two])).toEqual([there, other, two]);
    const done = says("c1", "done");
    expect(lineUp([there, other, two], [done])).toEqual([there, other, done]);
    // a yes to another clean, a photo or a problem leaves it where it is
    expect(lineUp([two], [says("c2", "accepted")])).toEqual([two, says("c2", "accepted")]);
    // "pressed by mistake? go back": what is ticked after that goes again
    expect(lineUp([done, says("c1", "on_site")], [one])).toHaveLength(3);
  });

  it("goes behind the step it belongs to, and is on the phone whether it went or not", () => {
    vi.stubGlobal("localStorage", storage());
    const from = (i: Sent): Sent => ({ ...i, by: "ana" });
    const q = [says("c7", "on_site"), ticked("c7", "beds")];
    expect(nextToSend(q, new Set())).toBe(q[0]);
    expect(nextToSend(q, new Set([taskPath("c7")]))).toBeUndefined();
    const keys = () => keptDay("ana", DAY)?.[0]?.progress.map((p) => p.key);
    keepDay("ana", DAY, [clean({ id: "c7", state: "on_site" })], takenSoFar());
    localStorage.setItem("pms.cleaner.queue", JSON.stringify([from(ticked("c7", "beds"))]));
    expect(keys()).toEqual(["beds"]);
    localStorage.removeItem("pms.cleaner.queue");
    markTaken("ana", from(ticked("c7", "beds", "bath")));
    expect(keys()).toEqual(["beds", "bath"]);
  });
});

describe("a clean somebody said no to (CLN-5)", () => {
  const row = (id: string, state = "accepted") => ({ id, state });
  it("stays where it stood when the office has taken it off the list", () => {
    const was = [row("a"), row("b", "declined"), row("c")];
    expect(withSaidNo(was, [row("a"), row("c")]).map((r) => r.id)).toEqual(["a", "b", "c"]);
    // the office does not know yet: it is still on the list, once
    expect(withSaidNo(was, was)).toEqual(was);
  });
  it("is a clean like the others when the office gives it to them again", () => {
    expect(withSaidNo([row("b", "declined")], [row("b", "assigned")])).toEqual([
      row("b", "assigned"),
    ]);
    // what else has gone is gone
    expect(withSaidNo([row("a"), row("b", "declined")], [])).toEqual([row("b", "declined")]);
    expect(withSaidNo(null, [row("a")])).toEqual([row("a")]);
  });
});
