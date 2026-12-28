import { describe, expect, it } from "vitest";
import { byCharacter } from "@pms/core";
import { createLogger } from "../logger.js";
import { fromLine, resendMailer } from "../mailer.js";
import { renderMail, type Mail } from "./compose.js";
import { CLEANER } from "./cleaner-copy.js";
import { GUEST, TEAM } from "./copy.js";

const APP = "https://pms.example";
const ICS = "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n";

const QUOTE = {
  name: "Clara",
  property: "Chiado Loft",
  arrival: "2027-07-10",
  departure: "2027-07-17",
  total: "€1,100",
  until: "Friday 1 January at 14:00",
  url: `${APP}/offer/abc`,
};

/** Every mail the product sends, with the values its caller passes. */
const MAILS: Record<string, Record<string, string>> = {
  booking_confirmation: {
    name: "Clara",
    property: "Chiado Loft",
    arrival: "2026-12-30",
    departure: "2027-01-03",
    reference: "BK-7Q2",
    total: "640.00 EUR",
    dueNow: "160.00 EUR",
    portalUrl: `${APP}/guest?token=abc`,
    ics: ICS,
  },
  booking_abandoned: {
    name: "Clara",
    property: "Chiado Loft",
    arrival: "2026-12-30",
    url: `${APP}/book/p1`,
  },
  guest_message: {
    name: "Clara",
    property: "Chiado Loft",
    body: "Hello Clara,\n\nThe tram stops 50 metres away.\nLine 28.",
    portalUrl: `${APP}/guest?token=abc`,
  },
  quote_offer: { ...QUOTE, words: "Dear Clara,\n\nthe terrace is yours for the whole week." },
  quote_changed: QUOTE,
  quote_reminder: { ...QUOTE, kept: "yes" },
  magic_link: { token: "t0k/en", purpose: "login" },
  new_password: { token: "t0k/en", purpose: "new_password" },
  account_notice: { kind: "password_changed" },
  invitation: { org: "Casa Atlântico", token: "t1", orgId: "o1" },
  owner_statement: {
    period: "2026-11",
    property: "Chiado Loft",
    netDue: "€1,204.50",
    portalUrl: `${APP}/owner/statements/s1`,
    attachment: `data:application/pdf;base64,${Buffer.from("%PDF-1.4").toString("base64")}`,
    attachmentName: "statement-2026-11.pdf",
  },
  owner_message: {
    period: "2026-11",
    property: "Chiado Loft",
    body: "Hello Helena,\n\nyou are right about the boiler. It comes off the next statement.",
    portalUrl: `${APP}/owner/statements/s1`,
  },
  scheduled_report: {
    name: "Monday numbers",
    report: "Occupancy",
    rows: "12",
    attachment: `data:text/csv;base64,${Buffer.from("a,b").toString("base64")}`,
  },
  billing_payment_failed: { amount: "49", currency: "EUR", url: `${APP}/settings/billing` },
  billing_dunning: { attempt: "2", url: `${APP}/settings/billing` },
  billing_suspended: { url: `${APP}/settings/billing` },
  break_glass_notice: { reason: "calendar stuck" },
  automation_test: { rule: "Welcome", body: "Hello Ana", missing: "wifi_password" },
};
const NOTICE = {
  property: "Chiado Loft",
  what: "The shower is leaking",
  urgency: "urgent",
  date: "2026-12-30",
  from: "11:00",
  to: "15:00",
  minutes: "90",
  name: "Rosa",
  owner: "Marta Reis",
  period: "2026-11",
  url: `${APP}/inbox`,
};
const mail = (template: string, locale: string, params = MAILS[template]!): Mail => ({
  to: "a@example.com",
  template,
  locale,
  params,
});

describe("mail", () => {
  it("is complete in every language: no hole, no key, no language missing", () => {
    for (const lang of ["en", "fr", "es", "pt", "ar", "de"])
      for (const [template, params] of Object.entries(MAILS)) {
        const m = renderMail(mail(template, lang, params), APP);
        for (const part of [m.subject, m.text, m.html]) {
          expect(part, `${template} ${lang}`).not.toMatch(/\{\w+\}|undefined|\[object/);
          expect(part.length).toBeGreaterThan(5);
        }
      }
    for (const lang of ["en", "fr", "ar"])
      for (const kind of Object.keys(TEAM.en.notices)) {
        const m = renderMail(mail("staff_notice", lang, { ...NOTICE, kind }), APP);
        expect(m.subject, `${kind} ${lang}`).not.toMatch(/\{\w+\}|undefined/);
        expect(m.text).toContain(`${APP}/inbox`);
      }
    for (const lang of ["en", "fr", "es", "pt", "ar", "de"])
      for (const kind of Object.keys(CLEANER.en.notices)) {
        const params = { ...NOTICE, kind, host: "Casa Atlântico", list: "10:00 – 15:00 · Chiado" };
        const m = renderMail(mail("cleaner_notice", lang, params), APP);
        for (const part of [m.subject, m.text, m.html])
          expect(part, `${kind} ${lang}`).not.toMatch(/\{\w+\}|undefined/);
        expect(m.sender).toBe("Casa Atlântico");
        expect(m.text).toContain(`${APP}/inbox`);
      }
    const keys = (o: object) => Object.keys(o).sort(byCharacter);
    for (const c of Object.values(CLEANER)) {
      expect(keys(c)).toEqual(keys(CLEANER.en));
      expect(keys(c.notices)).toEqual(keys(CLEANER.en.notices));
    }
    for (const c of Object.values(GUEST)) expect(keys(c)).toEqual(keys(GUEST.en));
    for (const c of Object.values(TEAM)) {
      expect(keys(c)).toEqual(keys(TEAM.en));
      expect(keys(c.account)).toEqual(keys(TEAM.en.account));
      expect(keys(c.notices)).toEqual(keys(TEAM.en.notices));
    }
  });

  it("writes to a guest in their language, as the place they booked", () => {
    const m = renderMail(mail("booking_confirmation", "pt-PT"), APP);
    expect(m.subject).toBe("A sua estadia em Chiado Loft está reservada");
    expect(m.sender).toBe("Chiado Loft");
    expect(m.text).toContain("Chegada: quarta-feira, 30 de dezembro de 2026");
    expect(m.text).not.toContain("OTAbridge");
    const ar = renderMail(mail("booking_confirmation", "ar"), APP);
    expect(ar.html).toContain('dir="rtl"');
  });

  it("sends the calendar and the report as files, not as text in the mail", () => {
    const booking = renderMail(mail("booking_confirmation", "en"), APP);
    expect(booking.attachments).toEqual([
      expect.objectContaining({
        filename: "stay.ics",
        base64: Buffer.from(ICS).toString("base64"),
      }),
    ]);
    expect(booking.text + booking.html).not.toContain("VCALENDAR");
    const report = renderMail(mail("scheduled_report", "en"), APP);
    expect(report.attachments[0]).toMatchObject({
      filename: "report.csv",
      contentType: "text/csv",
    });
    expect(report.text + report.html).not.toContain("base64");
    const statement = renderMail(mail("owner_statement", "fr"), APP);
    expect(statement.attachments[0]).toMatchObject({
      filename: "statement-2026-11.pdf",
      contentType: "application/pdf",
    });
  });

  it("does not promise an owner money that is not paid out this time", () => {
    const statement = (carried?: string) =>
      renderMail(
        mail("owner_statement", "en", {
          ...MAILS.owner_statement!,
          ...(carried ? { netDue: "€38", carried } : {}),
        }),
        APP,
      ).text;
    expect(statement()).toContain("Due to you: €1,204.50");
    expect(statement("kept")).toContain("On your next statement: €38");
    expect(statement("kept")).toContain("Nothing is paid out this time");
    expect(statement("owed")).toContain("comes off your next statement");
    expect(statement("owed")).not.toContain("Due to you");
  });

  it("keeps a guest's text as text", () => {
    const m = renderMail(
      mail("guest_message", "en", {
        property: 'Evil <img src=x onerror="x">',
        body: "<script>alert(1)</script>\nsecond line",
        portalUrl: "javascript:alert(1)",
      }),
      APP,
    );
    expect(m.html).not.toMatch(/<script|<img|href="javascript/i);
    expect(m.html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;<br>second line");
    expect(
      renderMail(mail("invitation", "en", { org: "A\r\nBcc: x@y.z", token: "t", orgId: "o" }), APP)
        .subject,
    ).toBe("A Bcc: x@y.z invites you to their team");
  });

  it("sends whoever holds an old sign-in link back to the page that makes a new one", () => {
    const link = (purpose: string) =>
      renderMail(mail("magic_link", "en", { token: "t0k/en", purpose }), APP);
    expect(link("login").text).toContain(`${APP}/api/v1/auth/magic?token=t0k%2Fen&from=login`);
    expect(link("login").html).toContain("magic?token=t0k%2Fen&amp;from=login");
    expect(link("owner_portal").text).not.toContain("from=");
  });

  it("says what a notice of a newer version says, even without a wording for it", () => {
    const m = renderMail(
      mail("staff_notice", "en", { kind: "tomorrow", text: "Something new happened" }),
      APP,
    );
    expect(m.subject).toBe("Something new happened");
  });

  it("names what a guest asked for, and writes its hours, in the reader's language", () => {
    const params = {
      kind: "extra_requested",
      property: "Chiado Loft",
      what: "late_check_out",
      detail: "13:00 (1 pm), Tuesday 13 October · €28",
      detail_fr: "13:00, mardi 13 octobre · 28 €",
      url: `${APP}/reservations/extras`,
    };
    const fr = renderMail(mail("staff_notice", "fr", params), APP);
    expect(fr.subject).toBe("Chiado Loft : un voyageur demande un départ tardif");
    expect(fr.text).toContain("13:00, mardi 13 octobre · 28 €.");
    expect(fr.text).not.toContain("Tuesday");
    // an extra of the host's own keeps the host's name for it
    const own = renderMail(mail("staff_notice", "en", { ...params, what: "Pool heating" }), APP);
    expect(own.subject).toBe("Chiado Loft: a guest asks for Pool heating");
  });

  it("tells a cleaner where and when, in their language, with a deadline only if there is one", () => {
    const job = {
      kind: "task_new",
      host: "Casa Atlântico",
      property: "Chiado Loft",
      address: "Rua Garrett 12, Lisboa",
      date: "2026-12-30",
      from: "11:00",
      to: "14:30",
      url: `${APP}/clean/abc`,
    };
    const pt = renderMail(mail("cleaner_notice", "pt", job), APP);
    expect(pt.subject).toBe("Chiado Loft: uma limpeza para si, quarta-feira, 30 de dezembro");
    expect(pt.text).toContain("A partir das 11:00, para terminar antes das 14:30.");
    expect(pt.text).toContain("Rua Garrett 12, Lisboa");
    const free = renderMail(mail("cleaner_notice", "en", { ...job, to: "23:59" }), APP);
    expect(free.text).toContain("Any time from 11:00.");
    expect(free.text).not.toContain("23:59");
  });

  it("puts the reader's name for us in front of the configured address", () => {
    expect(fromLine("OTAbridge <no-reply@otabridge.com>", "Chiado Loft")).toBe(
      '"Chiado Loft" <no-reply@otabridge.com>',
    );
    expect(fromLine("no-reply@otabridge.com", 'A" <x@y.z>\r\nBcc: q')).toBe(
      '"A x@y.z Bcc: q" <no-reply@otabridge.com>',
    );
  });

  it("hands Resend both halves, the files, the reply address and the key of the mail", async () => {
    const calls: { headers: Record<string, string>; body: Record<string, unknown> }[] = [];
    const mailer = resendMailer({
      apiKey: "k",
      from: "OTAbridge <no-reply@otabridge.com>",
      appUrl: APP,
      log: createLogger({ level: "silent", service: "test" }),
      fetchImpl: (async (_url: string, init: RequestInit) => {
        calls.push({
          headers: init.headers as Record<string, string>,
          body: JSON.parse(init.body as string) as Record<string, unknown>,
        });
        return new Response("{}", { status: 200 });
      }) as unknown as typeof fetch,
    });
    await mailer.send({
      ...mail("booking_confirmation", "en"),
      replyTo: "host@example.com",
      key: "confirm:1",
    });
    expect(calls[0]!.headers["Idempotency-Key"]).toBe("confirm:1");
    expect(calls[0]!.body).toMatchObject({
      from: '"Chiado Loft" <no-reply@otabridge.com>',
      to: ["a@example.com"],
      reply_to: "host@example.com",
      attachments: [{ filename: "stay.ics", content: Buffer.from(ICS).toString("base64") }],
    });
    expect(calls[0]!.body.html).toContain("<!doctype html>");
    expect(calls[0]!.body.text).toContain("Your stay is booked");
  });
});
