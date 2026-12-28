import { describe, expect, it } from "vitest";
import { eachOrg, oneByOne } from "./each-org.js";

const away = new Error("the database is away");

describe("work for every organization", () => {
  const run = async (orgs: string[], work: (org: string) => Promise<string>) => {
    const lines: unknown[] = [];
    const seen: string[] = [];
    const log = {
      warn: (...line: unknown[]) => void lines.push(line),
      error: (...line: unknown[]) => void lines.push(line),
    };
    const done = await eachOrg(log, "alerts.compute", orgs, (org) => {
      seen.push(org);
      return work(org);
    });
    return { seen, done, lines };
  };

  it("goes on behind the one where something went wrong, and says which one it was", async () => {
    const r = await run(["a", "b", "c"], (org) =>
      org === "b" ? Promise.reject(away) : Promise.resolve(org.toUpperCase()),
    );
    expect(r.seen).toEqual(["a", "b", "c", "b"]);
    expect(r.done).toEqual(["A", "C"]);
    expect(r.lines).toEqual([
      [{ orgId: "b", err: away }, "alerts.compute.once_more"],
      [{ orgId: "b", err: away }, "alerts.compute.failed"],
    ]);
  });

  it("has nothing lost when it was only for a moment", async () => {
    let deadlock = true;
    const r = await run(["a"], (org) => {
      if (!deadlock) return Promise.resolve(org.toUpperCase());
      deadlock = false;
      return Promise.reject(away);
    });
    expect(r.done).toEqual(["A"]);
    expect(r.lines).toEqual([[{ orgId: "a", err: away }, "alerts.compute.once_more"]]);
  });

  it("has failed when it went wrong everywhere twice", async () => {
    await expect(run(["a", "b"], () => Promise.reject(away))).rejects.toBe(away);
  });

  it("has failed when it went wrong with every single one", async () => {
    const trouble: string[] = [];
    const work = () => Promise.reject(away);
    await expect(oneByOne(["a", "b"], work, (id) => void trouble.push(id))).rejects.toBe(away);
    expect(trouble).toEqual(["a", "b"]);
  });

  it("has nothing to say when there is nobody", async () => {
    expect(
      await oneByOne(
        [],
        () => Promise.reject(away),
        () => undefined,
      ),
    ).toEqual([]);
  });
});
