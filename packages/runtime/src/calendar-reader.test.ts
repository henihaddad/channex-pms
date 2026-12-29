import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CalendarAddress } from "@pms/core";
import { fetchCalendarReader, nodeCalendarReader } from "./calendar-reader.js";

const ICS = "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n";
const seen: string[] = [];
/** A page that answers at once. */
const page =
  (
    status: number,
    headers: Record<string, string> = {},
    body: string | Buffer = "",
  ): RequestListener =>
  (_req, res) => {
    res.writeHead(status, headers).end(body);
  };
const pages = new Map<string, RequestListener>([
  [
    "/a.ics",
    (req, res) => {
      seen.push(String(req.headers["user-agent"]));
      if (req.headers["if-none-match"] === '"v1"') res.writeHead(304).end();
      else
        res
          .writeHead(200, { "content-type": "text/calendar", etag: '"v1"', "last-modified": "Sun" })
          .end(ICS);
    },
  ],
  ["/zip.ics", page(200, { "content-encoding": "gzip" }, gzipSync(ICS))],
  [
    "/latin.ics",
    page(
      200,
      { "content-type": "text/calendar; charset=iso-8859-1" },
      Buffer.from("Família", "latin1"),
    ),
  ],
  ["/moved", page(302, { location: "/a.ics" }, "elsewhere")],
  ["/loop", page(302, { location: "/loop" })],
  ["/inside", page(302, { location: "http://192.168.1.1/a.ics" })],
  ["/login", page(403)],
  ["/busy", page(503)],
  ["/big", page(200, {}, "x".repeat(5000))],
  ["/bomb", page(200, { "content-encoding": "gzip" }, gzipSync("x".repeat(500_000)))],
  ["/slow", () => undefined],
  [
    "/half",
    (_req, res) => {
      res.writeHead(200, { "content-length": "5000" });
      res.write("BEGIN:VCALENDAR");
      setTimeout(() => res.destroy(), 20);
    },
  ],
]);
let server: Server;
let base = "";
beforeAll(async () => {
  server = createServer((req, res) => {
    const answer = pages.get(req.url ?? "");
    if (typeof answer === "function") answer(req, res);
    else res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://localhost:${String((server.address() as AddressInfo).port)}`;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});

/** Our own test server is on a private address with a port: let that one pass, and only that. */
const check = (url: string): CalendarAddress =>
  url.startsWith(base)
    ? { ok: true, url, host: "localhost", site: "other" }
    : { ok: false, problem: "private", site: null };
const o = { check, isPublic: () => true, timeoutMs: 300, maxBytes: 4000 };

describe.each([
  ["on Node", nodeCalendarReader(o)],
  ["on Workers", fetchCalendarReader(o)],
])("reading a calendar %s", (_name, reader) => {
  const read = (path: string, headers = {}) => reader.read({ url: `${base}${path}`, ...headers });

  it("brings the text, and what to ask with the next time", async () => {
    expect(await read("/a.ics")).toEqual({
      kind: "text",
      text: ICS,
      etag: '"v1"',
      lastModified: "Sun",
    });
    expect(await read("/a.ics", { etag: '"v1"' })).toEqual({ kind: "unchanged" });
    expect(seen.at(-1)).toBe("OTAbridge calendar reader");
  });

  it("unpacks, and reads old encodings", async () => {
    expect(await read("/zip.ics")).toMatchObject({ kind: "text", text: ICS });
    expect(await read("/latin.ics")).toMatchObject({ text: "Família" });
  });

  it("follows a calendar that moved, but not for ever and not into a private network", async () => {
    expect(await read("/moved")).toMatchObject({ kind: "text", text: ICS });
    expect(await read("/loop")).toEqual({ kind: "problem", problem: "not_found" });
    expect(await read("/inside")).toEqual({ kind: "problem", problem: "private_address" });
  });

  it.each([
    ["/nothing", "not_found"],
    ["/login", "refused"],
    ["/busy", "busy"],
    ["/big", "too_big"],
    ["/bomb", "too_big"],
    ["/slow", "timeout"],
    ["/half", "unreachable"],
  ])("says what is wrong with %s", async (path, problem) => {
    expect(await read(path)).toEqual({ kind: "problem", problem });
  });
});

describe("on Node", () => {
  it("does not connect to a private machine behind an innocent name", async () => {
    const reader = nodeCalendarReader({ check, timeoutMs: 300 });
    expect(await reader.read({ url: `${base}/a.ics` })).toEqual({
      kind: "problem",
      problem: "private_address",
    });
  });

  it("says when nobody is there", async () => {
    const reader = nodeCalendarReader({
      ...o,
      check: (url) => ({ ok: true, url, host: "", site: "other" }),
    });
    expect(await reader.read({ url: "http://localhost:1/a.ics" })).toEqual({
      kind: "problem",
      problem: "unreachable",
    });
  });

  it("refuses by itself what the form would have refused", async () => {
    expect(await nodeCalendarReader().read({ url: "http://127.0.0.1/a.ics" })).toEqual({
      kind: "problem",
      problem: "private_address",
    });
  });
});
