import { describe, expect, it } from "vitest";
import { eachOrg, oneByOne } from "./each-org.js";

const away = new Error("the database is away");

describe("work for every organization", () => {
  it("goes on behind the one where something went wrong, and says which one it was", async () => {
    const lines: unknown[] = [];
    const seen: string[] = [];
    const done = await eachOrg(
      { error: (...line: unknown[]) => void lines.push(line) },
      "alerts.compute",
      ["a", "b", "c"],
      async (org) => {
        seen.push(org);
        if (org === "b") throw away;
        return org.toUpperCase();
      },
    );
    expect(seen).toEqual(["a", "b", "c"]);
    expect(done).toEqual(["A", "C"]);
    expect(lines).toEqual([[{ orgId: "b", err: away }, "alerts.compute.failed"]]);
  });

  it("has failed when it went wrong everywhere, so that the queue tries it again", async () => {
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
