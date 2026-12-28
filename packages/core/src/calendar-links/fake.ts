import type { CalendarAnswer, CalendarProblem, CalendarReader } from "./types.js";

/** Calendars kept in memory: for tests, and for trying the product out without the internet. */
export class FakeCalendarReader implements CalendarReader {
  private readonly pages = new Map<
    string,
    { answer: string | { problem: CalendarProblem }; version: number }
  >();
  /** Every address that was asked for, in order. */
  readonly asked: string[] = [];

  /** What an address answers from now on: a calendar, or a problem. */
  set(url: string, answer: string | { problem: CalendarProblem }): void {
    this.pages.set(url, { answer, version: (this.pages.get(url)?.version ?? 0) + 1 });
  }

  read(q: { url: string; etag?: string | null }): Promise<CalendarAnswer> {
    this.asked.push(q.url);
    const page = this.pages.get(q.url);
    if (!page) return Promise.resolve({ kind: "problem", problem: "not_found" });
    if (typeof page.answer !== "string")
      return Promise.resolve({ kind: "problem", problem: page.answer.problem });
    const etag = `"v${String(page.version)}"`;
    return Promise.resolve(
      q.etag === etag
        ? { kind: "unchanged" }
        : { kind: "text", text: page.answer, etag, lastModified: null },
    );
  }
}
