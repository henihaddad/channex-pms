import { describe, expect, it, vi } from "vitest";
import type { Logger } from "pino";
import {
  isReservedAddress,
  memoryMailer,
  renderMail,
  resendMailer,
  skipReserved,
} from "./mailer.js";

const log = { info: vi.fn(), error: vi.fn() } as unknown as Logger;

describe("mail to made-up people (spec 12 §12.3b)", () => {
  it("knows the addresses no mail server accepts", () => {
    for (const a of ["ana@example.com", "Ana <ana@guests.example>", "x@a.example.org", "o@b.test"])
      expect(isReservedAddress(a)).toBe(true);
    for (const a of [
      "ana@gmail.com",
      "sales@example-hotels.com",
      "x@testing.io",
      "y@myexample.net",
    ])
      expect(isReservedAddress(a)).toBe(false);
  });

  it("drops it without an error and still sends to real people", async () => {
    const { mailer, sent } = memoryMailer();
    const safe = skipReserved(mailer, log);
    const mail = { template: "guest_message", locale: "en", params: {} };
    await safe.send({ ...mail, to: "ana@example.com" });
    await safe.send({ ...mail, to: "ana@gmail.com" });
    expect(sent.map((m) => m.to)).toEqual(["ana@gmail.com"]);
  });
});

describe("letters to guests (spec 10 §10.6)", () => {
  const letter = {
    to: "ana@guests.test",
    template: "booking_confirmation",
    locale: "pt",
    params: {
      subject: "A sua estadia está confirmada:\n Casa do Largo",
      text: "Olá Ana,\n\nEsperamos por si.",
      ics: "BEGIN:VCALENDAR\r\nSUMMARY:Casa do Largo · São João\r\nEND:VCALENDAR",
      portalUrl: "https://pms.example/api/v1/guest/enter?token=t",
      reference: "ABC-123",
    },
  };

  it("go out as written, in the guest's language, with a subject on one line", () => {
    expect(renderMail(letter, "https://pms.example")).toEqual({
      subject: "A sua estadia está confirmada: Casa do Largo",
      text: "Olá Ana,\n\nEsperamos por si.",
    });
  });

  it("a mail to the people who work here still gets its words from the template", () => {
    const mail = {
      to: "x@y.test",
      template: "invitation",
      locale: "en",
      params: { orgId: "o1", token: "secret", organisation: "Casa" },
    };
    const { subject, text } = renderMail(mail, "https://pms.example");
    expect(subject).toBe("You have been invited");
    expect(text).toContain("https://pms.example/invite/o1/secret");
    expect(text).not.toContain("token: ");
  });

  it("carry the stay as a calendar file and never as text", async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(init.body as string) as Record<string, unknown> });
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    const mailer = resendMailer({
      apiKey: "re_test",
      from: "stays@pms.example",
      appUrl: "https://pms.example",
      log,
      fetchImpl,
    });
    await mailer.send(letter);
    const { ics: _file, ...plain } = letter.params;
    await mailer.send({ ...letter, params: plain });
    const [withFile, without] = calls.map((c) => c.body);
    expect(withFile).toMatchObject({ to: ["ana@guests.test"], text: letter.params.text });
    const [file] = withFile!.attachments as Array<{ filename: string; content: string }>;
    expect(file!.filename).toBe("stay.ics");
    expect(Buffer.from(file!.content, "base64").toString("utf8")).toBe(letter.params.ics);
    expect(without).not.toHaveProperty("attachments");
  });
});
