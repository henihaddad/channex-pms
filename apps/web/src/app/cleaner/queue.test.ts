import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { deliver, enqueue, ticked, withQueued, type Progress, type Queued } from "./queue";

let n = 0;
const item = (taskId: string, state: string, progress?: Progress[]): Queued => ({
  id: String(++n),
  taskId,
  body: { state, ...(progress ? { progress } : {}) },
  at: "2026-12-28T10:00:00Z",
});
const task = (id: string) => ({ id, state: "assigned", progress: [] as Progress[], photos: [] });
const tick = (key: string, done = true) => ({ key, done });

describe("what a cleaner did without a signal", () => {
  it("ticks of one task are one update, and carry the step they were made in", () => {
    const queue = [
      item("a", "accepted"),
      item("a", "on_site"),
      item("b", "accepted"),
      item("a", "on_site", [tick("beds")]),
      item("a", "on_site", [tick("beds"), tick("bins")]),
      item("a", "done", [tick("beds"), tick("bins"), tick("keys")]),
    ].reduce(enqueue, [] as Queued[]);
    expect(queue.map((i) => [i.taskId, i.body.state, i.body.progress?.length])).toEqual([
      ["a", "accepted", undefined],
      ["b", "accepted", undefined],
      ["a", "on_site", 2],
      ["a", "done", 3],
    ]);
  });

  it("one that is on its way stays apart from the ticks made meanwhile", () => {
    const first = item("a", "on_site", [tick("beds")]);
    const queue = enqueue([first], item("a", "on_site", [tick("beds"), tick("bins")]));
    // the answer to the first settles the first only
    expect(queue.filter((i) => i.id !== first.id)).toEqual(queue);
    expect(queue).toHaveLength(1);
  });

  it("an update waits for the one before it", async () => {
    const queue = [
      item("a", "on_site"),
      item("b", "accepted"),
      item("a", "done"),
      item("b", "on_site"),
    ];
    const sent: string[] = [];
    const settled = await deliver(queue, (i) => {
      sent.push(`${i.taskId} ${i.body.state}`);
      return Promise.resolve(i === queue[0] ? "later" : "settled");
    });
    expect(sent).toEqual(["a on_site", "b accepted", "b on_site"]);
    expect([...settled]).toEqual([queue[1]!.id, queue[3]!.id]);
  });

  it("whatever fails and however often: at the end the server has what the phone shows", async () => {
    const steps = fc.array(
      fc.record({
        taskId: fc.constantFrom("a", "b"),
        what: fc.constantFrom("next", "beds", "bins", "keys"),
        /** What the connection does right after it. */
        signal: fc.constantFrom("none", "none", "bad", "good"),
      }),
      { minLength: 4, maxLength: 25 },
    );
    const STATES = ["assigned", "accepted", "on_site", "done"];
    let finished = 0;
    await fc.assert(
      fc.asyncProperty(steps, fc.infiniteStream(fc.boolean()), async (all, lost) => {
        const server = new Map(["a", "b"].map((id) => [id, task(id)]));
        const seen = () => withQueued([...server.values()], queue);
        let queue: Queued[] = [];
        const send = async (signal: string) => {
          const settled = await deliver(queue, (i) => {
            if (signal === "bad" && lost.next().value) return Promise.resolve("later");
            const [cur, to] = [server.get(i.taskId)!, STATES.indexOf(i.body.state)];
            // the server's rule: a step at a time
            expect(to - STATES.indexOf(cur.state)).toBeLessThanOrEqual(1);
            server.set(i.taskId, withQueued([cur], [i])[0]!);
            return Promise.resolve("settled");
          });
          queue = queue.filter((i) => !settled.has(i.id));
        };
        for (const { taskId, what, signal } of all) {
          const now = seen().find((x) => x.id === taskId)!;
          const next = STATES[STATES.indexOf(now.state) + 1];
          if (what === "next" && next) queue = enqueue(queue, item(taskId, next, now.progress));
          else if (what !== "next" && now.state === "on_site")
            queue = enqueue(queue, item(taskId, "on_site", ticked(now.progress, what)));
          const before = seen();
          if (signal !== "none") await send(signal);
          // nothing on the screen moves because of the connection
          expect(seen()).toEqual(before);
        }
        const before = seen();
        await send("good");
        expect(queue).toEqual([]);
        expect([...server.values()]).toEqual(before);
        if (before.some((x) => x.state === "done")) finished++;
      }),
      { numRuns: 300 },
    );
    expect(finished).toBeGreaterThan(20);
  });

  it("a photo ticks its item and stays when it is unticked and ticked again", () => {
    const photo = ticked([tick("bins")], "beds", "p1");
    expect(photo).toEqual([tick("bins"), { key: "beds", done: true, photoRef: "p1" }]);
    const off = ticked(photo, "beds");
    expect(off.at(-1)).toEqual({ key: "beds", done: false, photoRef: "p1" });
    expect(ticked(off, "beds").at(-1)).toEqual({ key: "beds", done: true, photoRef: "p1" });
    expect(ticked(off, "beds", "p2").at(-1)).toEqual({ key: "beds", done: true, photoRef: "p2" });
  });
});
