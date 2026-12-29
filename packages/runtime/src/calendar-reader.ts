import type { LookupFunction } from "node:net";
import type { Readable } from "node:stream";
import {
  calendarAddress,
  isPublicAddress,
  type CalendarAnswer,
  type CalendarProblem,
  type CalendarReader,
} from "@pms/core";

/**
 * Fetching a calendar from an address somebody typed (spec 06 §6.7a, LINK-2). The address is
 * checked before every request, redirects included, and on Node every connection is checked
 * once more for where it really leads: a public name may point at a machine in our own network.
 */
const TIMEOUT_MS = 10_000;
/** A calendar with thousands of stays is still smaller than this. */
const MAX_BYTES = 2_000_000;
const MAX_REDIRECTS = 4;

interface Options {
  timeoutMs?: number;
  maxBytes?: number;
  /** For tests: which addresses may be asked for. */
  check?: typeof calendarAddress;
  /** For tests: which numbers may be connected to. */
  isPublic?: (ip: string) => boolean;
}

/** What one request came back with, before anybody decided what it means. */
type Response =
  | { status: number; header: (name: string) => string | null; text: () => Promise<string> }
  | { problem: CalendarProblem };

type Ask = (url: string, headers: Record<string, string>) => Promise<Response>;

function reader(ask: Ask, o: Options): CalendarReader {
  const no = (problem: CalendarProblem): CalendarAnswer => ({ kind: "problem", problem });
  return {
    async read({ url, etag, lastModified }) {
      const headers = {
        accept: "text/calendar, text/plain;q=0.9, */*;q=0.1",
        "user-agent": "OTAbridge calendar reader",
        ...(etag ? { "if-none-match": etag } : {}),
        ...(lastModified ? { "if-modified-since": lastModified } : {}),
      };
      let next = url;
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const address = (o.check ?? calendarAddress)(next);
        if (!address.ok)
          return no(
            // a calendar that sends people to its web page has nothing for us any more
            address.problem === "private" || address.problem === "credentials"
              ? "private_address"
              : "not_calendar",
          );
        const r = await ask(address.url, headers);
        if ("problem" in r) return no(r.problem);
        if (r.status === 304) return { kind: "unchanged" };
        if (r.status >= 300 && r.status < 400) {
          const to = r.header("location");
          if (!to || !URL.canParse(to, address.url)) return no("not_found");
          next = new URL(to, address.url).toString();
          continue;
        }
        if (r.status === 404 || r.status === 410) return no("not_found");
        if (r.status === 429 || r.status >= 500) return no("busy");
        if (r.status !== 200) return no("refused");
        try {
          return {
            kind: "text",
            text: await r.text(),
            etag: r.header("etag"),
            lastModified: r.header("last-modified"),
          };
        } catch (err) {
          return no(problemOf(err));
        }
      }
      return no("not_found");
    },
  };
}

class TooBig extends Error {}
class PrivateAddress extends Error {}

function problemOf(err: unknown): CalendarProblem {
  if (err instanceof TooBig) return "too_big";
  const causes = [err, (err as { cause?: unknown } | null)?.cause];
  if (causes.some((e) => e instanceof PrivateAddress)) return "private_address";
  const names = causes.map((e) => (e as { name?: string } | null)?.name);
  return names.includes("TimeoutError") || names.includes("AbortError") ? "timeout" : "unreachable";
}

/** The text of a body in pieces, given up as soon as it is longer than a calendar. */
async function textOf(
  body: AsyncIterable<Uint8Array>,
  contentType: string | null,
  maxBytes: number,
): Promise<string> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of body) {
    size += part.byteLength;
    if (size > maxBytes) throw new TooBig();
    parts.push(part);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.byteLength;
  }
  const charset = /charset="?([\w-]+)/i.exec(contentType ?? "")?.[1] ?? "utf-8";
  try {
    return new TextDecoder(charset).decode(all);
  } catch {
    return new TextDecoder().decode(all);
  }
}

/** For Node: the worker, and the web app on a server of its own. */
export function nodeCalendarReader(o: Options = {}): CalendarReader {
  const isPublic = o.isPublic ?? isPublicAddress;
  return reader(async (url, headers) => {
    const [http, https, dns, zlib] = await Promise.all([
      import("node:http"),
      import("node:https"),
      import("node:dns"),
      import("node:zlib"),
    ]);
    /** Resolves a name and keeps only what is on the public internet: that is where we connect. */
    const lookup: LookupFunction = (host, options, done) => {
      dns.lookup(host, { ...options, all: true }, (err, found) => {
        if (err) return void done(err, "", 0);
        const open = found.filter((a) => isPublic(a.address));
        const first = open[0];
        if (!first) return void done(new PrivateAddress(), "", 0);
        if (options.all) done(null, open);
        else done(null, first.address, first.family);
      });
    };
    return new Promise<Response>((resolve) => {
      const signal = AbortSignal.timeout(o.timeoutMs ?? TIMEOUT_MS);
      const request = (url.startsWith("https:") ? https : http).get(
        url,
        { headers: { ...headers, "accept-encoding": "gzip, identity" }, lookup, signal },
        (res) => {
          const header = (name: string) => {
            const v = res.headers[name];
            return (Array.isArray(v) ? v[0] : v) ?? null;
          };
          const status = res.statusCode ?? 0;
          // nobody reads the page behind a redirect or an error
          if (status !== 200) res.resume();
          resolve({
            status,
            header,
            text: async () => {
              const body: Readable =
                header("content-encoding") === "gzip" ? res.pipe(zlib.createGunzip()) : res;
              res.on("error", (err) => body.destroy(err));
              try {
                return await textOf(body, header("content-type"), o.maxBytes ?? MAX_BYTES);
              } finally {
                res.destroy();
              }
            },
          });
        },
      );
      request.on("error", (err) => {
        resolve({ problem: signal.aborted ? "timeout" : problemOf(err) });
      });
    });
  }, o);
}

/**
 * For Cloudflare Workers, which can only reach the public internet and have no sockets of their
 * own to look at (ADR-0008).
 */
export function fetchCalendarReader(
  o: Options & { fetch?: typeof globalThis.fetch } = {},
): CalendarReader {
  const ask = o.fetch ?? ((...args: Parameters<typeof globalThis.fetch>) => fetch(...args));
  return reader(async (url, headers) => {
    try {
      const res = await ask(url, {
        headers,
        redirect: "manual",
        signal: AbortSignal.timeout(o.timeoutMs ?? TIMEOUT_MS),
      });
      return {
        status: res.status,
        header: (name) => res.headers.get(name),
        text: () =>
          textOf(
            res.body ?? new Blob([]).stream(),
            res.headers.get("content-type"),
            o.maxBytes ?? MAX_BYTES,
          ),
      };
    } catch (err) {
      return { problem: problemOf(err) };
    }
  }, o);
}
