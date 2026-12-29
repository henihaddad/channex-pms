import { Money } from "@pms/core";
import { queryString, type HttpRequest, type HttpTransport } from "../transport/http.js";

/**
 * Whop's REST API (ADR-0014): JSON over `https://api.whop.com/api/v1`, a Bearer company key,
 * response shapes pinned by date. Amounts on the wire are decimal numbers in major units
 * ("29.99"), so they are converted from and to integer minor units here and nowhere else.
 */
export const WHOP_API = "https://api.whop.com/api/v1";
// docs: https://docs.whop.com/api-reference/overview.md (Api-Version-Date pins the shapes)
export const WHOP_API_VERSION_DATE = "2026-12-01";

export class WhopError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = "WhopError";
  }
}

export interface WhopCallOptions {
  query?: Record<string, string>;
  body?: unknown;
  idempotencyKey?: string;
  timeoutMs?: number;
}

export class WhopClient {
  private account: Promise<string> | null;

  /**
   * @param apiKey resolved per call: on Workers the key lives in the Secrets Store and is read
   *   through its binding, asynchronously.
   */
  constructor(
    private readonly http: HttpTransport,
    private readonly apiKey: () => Promise<string>,
    accountId?: string,
  ) {
    this.account = accountId ? Promise.resolve(accountId) : null;
  }

  async call<T>(
    method: HttpRequest["method"],
    path: string,
    opts: WhopCallOptions = {},
  ): Promise<T> {
    const key = await this.apiKey();
    const res = await this.http.request({
      method,
      path,
      ...(opts.query ? { query: opts.query } : {}),
      ...(opts.body !== undefined ? { body: opts.body } : {}),
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
        "api-version-date": WHOP_API_VERSION_DATE,
        ...(opts.idempotencyKey ? { "idempotency-key": opts.idempotencyKey.slice(0, 255) } : {}),
      },
      ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
    });
    if (res.status >= 400) {
      const e = (res.body as { error?: { message?: string; code?: string } } | null)?.error;
      throw new WhopError(res.status, e?.message ?? `whop ${String(res.status)}`, e?.code);
    }
    return res.body as T;
  }

  /** The company the key belongs to (`biz_…`), asked once per isolate. */
  accountId(): Promise<string> {
    if (!this.account) {
      // docs: whop GET /accounts/me
      const p = this.call<{ id: string }>("GET", "/accounts/me").then((a) => a.id);
      p.catch(() => {
        this.account = null;
      });
      this.account = p;
    }
    return this.account;
  }
}

/** Minor units to the decimal number Whop's price fields take (12050 EUR → 120.5). */
export function toWhopAmount(minor: number, currency: string): number {
  return Number(Money.of(minor, currency).toDecimalString());
}

/** A Whop amount ("120.50", or a number) back to integer minor units, exactly. */
export function fromWhopAmount(amount: string | number, currency: string): number {
  const exp = Money.exponent(currency);
  const text = typeof amount === "number" ? amount.toFixed(exp) : amount;
  return Money.parse(text, currency).minor;
}

/**
 * JSON over fetch, with the query string; `fetch` is called on the global (Workers insist). It
 * throws when no answer comes in time, a minute where the request names none.
 */
export function whopTransport(baseUrl = WHOP_API, fetchImpl: typeof fetch = fetch): HttpTransport {
  return {
    async request(req) {
      const init: RequestInit = {
        method: req.method,
        headers: { ...req.headers },
        signal: AbortSignal.timeout(req.timeoutMs ?? 60_000),
      };
      if (req.body !== undefined) init.body = JSON.stringify(req.body);
      const res = await fetchImpl.call(
        globalThis,
        `${baseUrl}${req.path}${queryString(req.query)}`,
        init,
      );
      const text = await res.text();
      let body: unknown = null;
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        body = text;
      }
      const headers: Record<string, string> = {};
      res.headers.forEach((v, k) => {
        headers[k] = v;
      });
      return { status: res.status, headers, body };
    },
  };
}
