import { describe, expect, it } from "vitest";
import { ACCOUNT_LANGUAGES, writeMail, type AccountLanguage } from "../mail/index.js";
import { reportMail } from "./report-mail.js";
import { daysBetween } from "./report-text.js";
import { reportWords } from "./report-words/index.js";
import { REPORT_KEYS, REPORTS, reportTable, type ReportTable } from "./reports.js";

const plain = (s: string) => s.replace(/[\u00a0\u202f]/g, " ");
const about = {
  period: daysBetween("2026-12-28", "2026-12-28"),
  property: null as string | null,
  cadence: "daily",
} as const;
const url = "https://pms.example/reports/arrivals?from=2026-12-28&to=2026-12-28";
const written = (table: ReportTable, language: AccountLanguage, more: Partial<typeof about> = {}) =>
  writeMail(
    {
      template: "scheduled_report",
      locale: language,
      params: {
        ...reportMail(table, language, { ...about, ...more }),
        brand: "Casa & Co",
        url,
        change: "https://pms.example/reports#mails",
      },
    },
    { appUrl: "https://pms.example", product: "OTAbridge" },
  );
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
    const mail = written(arrivals(["Matteo Ricci", "Ana <b>Silva</b>"]), "en");
    expect(mail.subject).toBe("Arrivals · Mon 28 December 2026");
    expect(mail.fromName).toBe("Casa & Co");
    expect(mail.text).toContain(
      "Mon 28 Dec 2026 · Matteo Ricci · Foz Beach House · House · 2 · 3 · –",
    );
    expect(mail.text).toContain("Total · Guests 4");
    expect(mail.text).toContain("You get this email every morning because someone at Casa & Co");
    expect(mail.text).toContain(`Open this report:\n${url}`);
    expect(mail.text).toContain("https://pms.example/reports#mails");
    // the columns that say most; the file has the others
    expect(mail.text).not.toContain("HMABCDEF12");
    expect(mail.html).toContain("Matteo Ricci");
    // what a guest is called never becomes a tag, and an address keeps its ampersands
    expect(mail.html).toContain("Ana &lt;b&gt;Silva&lt;/b&gt;");
    expect(mail.html).not.toContain("<b>Silva");
    expect(mail.html).toContain("from=2026-12-28&amp;to=2026-12-28");
    expect(mail.html).toContain("Casa &amp; Co");
  });

  it("is a table on a wide screen and a card for each row on a phone", () => {
    const { html } = written(arrivals(["Matteo Ricci"]), "en");
    expect(html.match(/scope="col"/g)).toHaveLength(7);
    // the name of its column stands in every cell, hidden where the names are on top
    const cell = /<td[^>]*>(<span class="name[^>]*>[^<]*<\/span>)<bdi>Matteo Ricci<\/bdi><\/td>/;
    expect(cell.exec(html)?.[1]).toMatch(/display:none;mso-hide:all;.*>Guest<\/span>$/);
    expect(html).toMatch(/@media \(max-width:520px\)\{\n\.rows thead/);
    // what has no value takes no line of the card
    expect(html).toMatch(/class="ink line none"[^>]*><span[^>]*>Expected at</);
  });

  it("shows the first rows of a long list and says how many there are", () => {
    const mail = written(
      arrivals(Array.from({ length: 31 }, (_, i) => `Guest ${String(i + 1)}`)),
      "en",
      { property: "Foz Beach House" },
    );
    expect(mail.subject).toBe("Arrivals · Mon 28 December 2026 · Foz Beach House");
    expect(mail.text).toContain("Guest 20 ·");
    expect(mail.text).not.toContain("Guest 21 ·");
    expect(mail.text).toContain("These are the first 20 of 31 rows.");
    expect(mail.text).toContain("Guests 62");
  });

  it("says that there is nothing instead of showing an empty table", () => {
    const mail = written(reportTable("arrivals", { rows: [] }), "fr");
    expect(mail.text).toContain("Il n’y a rien pour cette période.");
    expect(mail.html).not.toContain('role="table"');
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
    const { text, html } = written(money, "en");
    expect(plain(text)).toContain("EUR · Card · €120.00 · −€20.00 · €100.00");
    // the word stands in the first cell that holds nothing: after the currency
    expect(plain(text)).toContain("TND · Total · Received TND 90.000");
    expect(html).toContain("<bdi>Total</bdi>");
    for (const language of ACCOUNT_LANGUAGES)
      for (const key of REPORT_KEYS) {
        const mail = written(
          reportTable(key, { rows: [{ values: {}, currency: "EUR" }] }),
          language,
        );
        expect(mail.subject).toContain(reportWords(language).reports[key].name);
        expect(mail.text + mail.html.replace(/<style>[\s\S]*?<\/style>/g, "")).not.toMatch(
          /undefined|null|\{[a-z]+\}/,
        );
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
