import { describe, expect, it } from "vitest";
import { reportMail } from "./report-mail.js";
import { daysBetween } from "./report-text.js";
import { REPORT_LANGUAGES, reportWords } from "./report-words/index.js";
import { REPORT_KEYS, REPORTS, reportTable } from "./reports.js";

const plain = (s: string) => s.replace(/[\u00a0\u202f]/g, " ");
const about = {
  period: daysBetween("2026-12-28", "2026-12-28"),
  property: null,
  organization: "Casa & Co",
  cadence: "daily",
  url: "https://pms.example/reports/arrivals?from=2026-12-28&to=2026-12-28",
} as const;
const arrivals = (guests: string[]) =>
  reportTable("arrivals", {
    rows: guests.map((guest) => ({
      values: {
        arrival: "2026-12-28",
        guest,
        property: "Foz Beach House",
        unit: "House",
        guests: 2,
        nights: 3,
        departure: "2026-12-31",
        reference: "HMABCDEF12",
      },
    })),
    totals: [{ values: { guests: guests.length * 2 } }],
  });

describe("a report by mail", () => {
  it("can be read without opening anything", () => {
    const mail = reportMail(arrivals(["Matteo Ricci", "Ana <b>Silva</b>"]), "en", about);
    expect(mail.subject).toBe("Arrivals · Mon 28 December 2026");
    expect(mail.text).toContain(
      "Mon 28 Dec 2026 · Matteo Ricci · Foz Beach House · House · 2 · 3 · –",
    );
    expect(mail.text).toContain("Total · Guests 4");
    expect(mail.text).toContain(
      "Somebody at Casa & Co set this report up to go out every morning.",
    );
    expect(mail.text).toContain(`Open this report\n${about.url}`);
    // the columns that say most; the file has the others
    expect(mail.text).not.toContain("HMABCDEF12");
    expect(mail.html).toContain("Matteo Ricci");
    // what a guest is called never becomes a tag, and an address keeps its ampersands
    expect(mail.html).toContain("Ana &lt;b&gt;Silva&lt;/b&gt;");
    expect(mail.html).not.toContain("<b>Silva");
    expect(mail.html).toContain("from=2026-12-28&amp;to=2026-12-28");
    expect(mail.html).toContain("Casa &amp; Co");
  });

  it("shows the first rows of a long list and says how many there are", () => {
    const mail = reportMail(
      arrivals(Array.from({ length: 31 }, (_, i) => `Guest ${String(i + 1)}`)),
      "en",
      {
        ...about,
        property: "Foz Beach House",
      },
    );
    expect(mail.subject).toBe("Arrivals · Mon 28 December 2026 · Foz Beach House");
    expect(mail.text).toContain("Guest 20 ·");
    expect(mail.text).not.toContain("Guest 21 ·");
    expect(mail.text).toContain("These are the first 20 of 31 rows.");
    expect(mail.text).toContain("Guests 62");
  });

  it("says that there is nothing instead of showing an empty table", () => {
    const mail = reportMail(reportTable("arrivals", { rows: [] }), "fr", about);
    expect(mail.text).toContain("Il n’y a rien pour cette période.");
    expect(mail.html).not.toContain("<table");
  });

  it("keeps two currencies apart and writes every report in every language", () => {
    const money = reportTable("payments_by_method", {
      rows: [
        {
          currency: "EUR",
          values: {
            method: "card",
            payments: 2,
            received: 12_000,
            given_back: -2_000,
            net_received: 10_000,
          },
        },
        {
          currency: "TND",
          values: {
            method: "cash",
            payments: 1,
            received: 90_000,
            given_back: 0,
            net_received: 90_000,
          },
        },
      ],
      totals: [
        { currency: "EUR", values: { received: 12_000, given_back: -2_000, net_received: 10_000 } },
        { currency: "TND", values: { received: 90_000, given_back: 0, net_received: 90_000 } },
      ],
    });
    const { text, html } = reportMail(money, "en", about);
    expect(plain(text)).toContain("EUR · Card · €120.00 · −€20.00 · €100.00");
    expect(plain(text)).toContain("Total · Received TND 90.000");
    // the word stands in the first cell that holds nothing: after the currency
    expect(html.replace(/<[^>]+>/g, "|")).toMatch(/\|EUR\|+Total\|/);
    for (const language of REPORT_LANGUAGES)
      for (const key of REPORT_KEYS) {
        const mail = reportMail(
          reportTable(key, { rows: [{ values: {}, currency: "EUR" }] }),
          language,
          about,
        );
        expect(mail.subject).toContain(reportWords(language).reports[key].name);
        expect(mail.text + mail.html).not.toMatch(/undefined|null|\{[a-z]+\}/);
        expect(mail.html).toContain(language === "ar" ? 'dir="rtl"' : 'dir="ltr"');
      }
  });

  it("leaves nothing in a mail that the report does not have", () => {
    for (const key of REPORT_KEYS) {
      const { brief, columns } = REPORTS[key];
      expect(brief.length, key).toBeLessThanOrEqual(7);
      expect(columns).toEqual(expect.arrayContaining([...brief]));
      expect(new Set(brief).size).toBe(brief.length);
    }
  });
});
