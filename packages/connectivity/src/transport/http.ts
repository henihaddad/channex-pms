/** Minimal HTTP port so the Channex client can be replayed from fixtures and recorded against staging. */
export interface HttpRequest {
  method: "GET" | "POST" | "PUT" | "DELETE";
  path: string;
  query?: Record<string, string>;
  body?: unknown;
  headers?: Record<string, string>;
  timeoutMs?: number;
  /** The answer is a file: when the call succeeds, `body` is an `HttpFile` and not parsed text. */
  file?: boolean;
}

export interface HttpFile {
  bytes: Uint8Array;
  contentType: string | null;
}

/** More than any channel lets a guest send. A larger answer is refused, never cut off. */
export const LARGEST_FILE = 25 * 1024 * 1024;

export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  body: unknown;
}

export interface HttpTransport {
  request(req: HttpRequest): Promise<HttpResponse>;
}

export function queryString(q?: Record<string, string>): string {
  if (!q || Object.keys(q).length === 0) return "";
  return (
    "?" +
    Object.entries(q)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join("&")
  );
}

export class FetchTransport implements HttpTransport {
  constructor(
    private readonly baseUrl: string,
    private readonly apiKey: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async request(req: HttpRequest): Promise<HttpResponse> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), req.timeoutMs ?? 30_000);
    try {
      const init: RequestInit = {
        method: req.method,
        headers: {
          "content-type": "application/json",
          "user-api-key": this.apiKey,
          ...req.headers,
        },
        signal: controller.signal,
      };
      if (req.body !== undefined) init.body = JSON.stringify(req.body);
      if (req.file) init.redirect = "manual";
      const url = `${this.baseUrl}${req.path}${queryString(req.query)}`;
      // called on the global, never on this instance: Workers reject `fetch` with a foreign `this`
      let res = await this.fetchImpl.call(globalThis, url, init);
      // a file lies in a storage of its own (docs: changelog, temporary attachment URLs from CDN),
      // and our key has no business there
      const elsewhere = req.file ? storageLink(res, url) : null;
      if (elsewhere)
        res = await this.fetchImpl.call(globalThis, elsewhere, {
          redirect: "error",
          signal: controller.signal,
        });
      if (req.file && res.ok)
        return {
          status: res.status,
          headers: Object.fromEntries(res.headers.entries()),
          body: await fileOf(res),
        };
      const text = await res.text();
      let body: unknown = null;
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        body = text;
      }
      return { status: res.status, headers: Object.fromEntries(res.headers.entries()), body };
    } finally {
      clearTimeout(timer);
    }
  }
}

/** Where an answer sends us for the file itself: a public host over https, or nowhere. */
function storageLink(res: Response, from: string): string | null {
  const to = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
  if (!to) return null;
  const url = new URL(to, from);
  const named = /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i.test(url.hostname);
  if (url.protocol !== "https:" || !named || url.username || url.password)
    throw new Error("the file lies at an address we do not follow");
  return url.href;
}

async function fileOf(res: Response): Promise<HttpFile> {
  const tooLarge = () => new Error(`the file is larger than ${String(LARGEST_FILE)} bytes`);
  if (Number(res.headers.get("content-length") ?? 0) > LARGEST_FILE) throw tooLarge();
  const parts: Uint8Array[] = [];
  let size = 0;
  const reader = (res.body as ReadableStream<Uint8Array> | null)?.getReader();
  for (let part = await reader?.read(); part && !part.done; part = await reader?.read()) {
    size += part.value.length;
    if (size > LARGEST_FILE) {
      await reader?.cancel();
      throw tooLarge();
    }
    parts.push(part.value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.length;
  }
  return { bytes, contentType: res.headers.get("content-type") };
}
