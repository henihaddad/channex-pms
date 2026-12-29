import { describe, expect, it } from "vitest";
import { FetchTransport, LARGEST_FILE, type HttpFile } from "./http.js";

const API = "https://app.channex.io";
const PHOTO = Uint8Array.from([0xff, 0xd8, 0xff, 1, 2, 3]);

/** Answers what it is told to, address by address, and remembers what was asked with what. */
function web(answers: Record<string, () => Response>) {
  const asked: Array<{ url: string; key: string | null; redirect: RequestInit["redirect"] }> = [];
  const http = new FetchTransport(API, "secret-key", ((url: string, init: RequestInit = {}) => {
    asked.push({
      url,
      key: new Headers(init.headers).get("user-api-key"),
      redirect: init.redirect,
    });
    return Promise.resolve(answers[url]!());
  }) as typeof fetch);
  return { http, asked };
}
const read = (http: FetchTransport) =>
  http.request({ method: "GET", path: "/api/v1/attachments/1/tap.jpg", file: true });
const link = `${API}/api/v1/attachments/1/tap.jpg`;
const moved = (to: string) => () => new Response(null, { status: 302, headers: { location: to } });

describe("a file from the provider (MSG-30)", () => {
  it("arrives byte for byte", async () => {
    const { http, asked } = web({
      [link]: () => new Response(PHOTO, { headers: { "content-type": "image/jpeg" } }),
    });
    const res = await read(http);
    expect((res.body as HttpFile).bytes).toEqual(PHOTO);
    expect((res.body as HttpFile).contentType).toBe("image/jpeg");
    expect(asked).toEqual([{ url: link, key: "secret-key", redirect: "manual" }]);
  });

  it("is fetched from the storage it lies in without our key", async () => {
    const storage = "https://files.example.com/tap.jpg?signature=1";
    const { http, asked } = web({
      [link]: moved(storage),
      [storage]: () => new Response(PHOTO),
    });
    expect(((await read(http)).body as HttpFile).bytes).toEqual(PHOTO);
    expect(asked[1]).toEqual({ url: storage, key: null, redirect: "error" });
  });

  it("is not looked for at an address inside a network, or an open one", async () => {
    for (const to of [
      "http://files.example.com/tap.jpg",
      "https://127.0.0.1/tap.jpg",
      "https://[::1]/tap.jpg",
      "https://localhost/tap.jpg",
      "https://storage/tap.jpg",
      "https://storage.internal/tap.jpg",
      "https://files.example.com:8443/tap.jpg",
      "https://user:word@files.example.com/tap.jpg",
      "file:///etc/passwd",
    ]) {
      const { http, asked } = web({ [link]: moved(to) });
      await expect(read(http), to).rejects.toThrow(/do not follow/);
      expect(asked).toHaveLength(1);
    }
  });

  it("is refused when it is larger than anything a guest can send, said or not", async () => {
    const said = web({
      [link]: () => new Response("x", { headers: { "content-length": String(LARGEST_FILE + 1) } }),
    });
    await expect(read(said.http)).rejects.toThrow(/larger/);
    const part = new Uint8Array(LARGEST_FILE / 5);
    let left = 6;
    const unsaid = web({
      [link]: () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull(c) {
              if (left-- > 0) c.enqueue(part);
              else c.close();
            },
          }),
        ),
    });
    await expect(read(unsaid.http)).rejects.toThrow(/larger/);
  });

  it("an answer that is no file is read like any other", async () => {
    const { http } = web({
      [link]: () => Response.json({ errors: { title: "Not Found" } }, { status: 404 }),
    });
    expect(await read(http)).toMatchObject({
      status: 404,
      body: { errors: { title: "Not Found" } },
    });
  });
});
