import { beforeEach, describe, expect, it, vi } from "vitest";
import { fromShelf, pictureHere, shelve, tidyShelf, unshelve } from "./photo-shelf";

const blob = (text: string) => new Blob([text], { type: "image/jpeg" });
const has = async (...ids: string[]) =>
  Promise.all(ids.map(async (id) => (await fromShelf(id))?.text() ?? null));

/** What a browser's cache does, as far as the shelf uses it. */
function cacheLike() {
  const kept = new Map<string, Response>();
  const cache = {
    put: (url: string, res: Response) => {
      kept.set(url, res);
      return Promise.resolve();
    },
    match: (req: string | Request) =>
      Promise.resolve(kept.get(typeof req === "string" ? req : new URL(req.url).pathname)?.clone()),
    delete: (req: string | Request) =>
      Promise.resolve(kept.delete(typeof req === "string" ? req : new URL(req.url).pathname)),
    keys: () => Promise.resolve([...kept.keys()].map((u) => new Request(`https://phone.test${u}`))),
  };
  return { open: () => Promise.resolve(cache) };
}

describe.each([
  ["a browser with a cache", () => cacheLike()],
  ["one that has none", () => undefined],
  ["one that lets nobody use it", () => ({ open: () => Promise.reject(new Error("insecure")) })],
])("photos on the phone (OPS-6), in %s", (_, caches) => {
  beforeEach(async () => {
    vi.unstubAllGlobals();
    await tidyShelf(new Set(), 0);
    vi.stubGlobal("caches", caches());
  });

  it("are there until nobody needs them", async () => {
    await shelve("beds", blob("beds"));
    await shelve("bath", blob("bath"));
    expect(await has("beds", "bath", "never")).toEqual(["beds", "bath", null]);
    // somebody may still be writing what a new one shows
    await tidyShelf(new Set(["beds"]));
    expect(await has("beds", "bath")).toEqual(["beds", "bath"]);
    // whoever signs out leaves only what the office has not got yet
    await tidyShelf(new Set(["beds"]), 0);
    expect(await has("beds", "bath")).toEqual(["beds", null]);
  });

  it("are shown from there, and one that was taken by mistake is gone at once", async () => {
    await shelve("beds", blob("beds"));
    const at = await pictureHere("beds");
    expect(at).toMatch(/^blob:/);
    expect(await pictureHere("beds")).toBe(at);
    await unshelve("beds");
    expect(await pictureHere("beds")).toBeNull();
    expect(await has("beds")).toEqual([null]);
  });
});
