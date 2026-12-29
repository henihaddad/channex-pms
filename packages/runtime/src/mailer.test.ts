import { readdirSync, readFileSync } from "node:fs";
import { createServer, type AddressInfo, type Server } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { MAIL_TEMPLATES, TransientError } from "@pms/core";
import { loadConfig } from "./config.js";
import { createLogger } from "./logger.js";
import {
  mailAddress,
  mailHouse,
  resendMailer,
  selectMailer,
  sendsMail,
  smtpMailer,
} from "./mailer.js";

const log = createLogger({ level: "silent", service: "test" });
const from = "OTAbridge <no-reply@otabridge.example>";
const appUrl = "https://app.example.com";

const confirmation = {
  to: "clara@example.com",
  template: "booking_confirmation",
  locale: "fr",
  params: {
    name: "Clara",
    brand: 'Maison "Sœur"',
    property: "Loft d'Alfama",
    arrival: "2027-04-12",
    departure: "2027-04-21",
    checkIn: "15:00",
    checkOut: "11:00",
    reference: "OTA-7K2M9Q",
    total: "966,60 €",
    portalUrl: "https://app.example.com/guest?token=abc",
    replyTo: "bonjour@maison.example",
    ics: "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n",
  },
};

describe("the address mail is sent from", () => {
  it("is taken apart whichever way it was written", () => {
    expect(mailAddress(from)).toEqual({ name: "OTAbridge", address: "no-reply@otabridge.example" });
    expect(mailAddress('"Saudade, Lda" <mail@saudade.example>')).toEqual({
      name: "Saudade, Lda",
      address: "mail@saudade.example",
    });
    expect(mailAddress("<mail@saudade.example>")).toEqual({
      name: "",
      address: "mail@saudade.example",
    });
    expect(mailAddress(" mail@saudade.example ")).toEqual({
      name: "",
      address: "mail@saudade.example",
    });
  });

  it("names the product on its own letters", () => {
    expect(mailHouse({ MAIL_FROM: from, NEXT_PUBLIC_APP_URL: `${appUrl}/` })).toEqual({
      appUrl,
      product: "OTAbridge",
    });
    expect(
      mailHouse({ MAIL_FROM: "mail@saudade.example", NEXT_PUBLIC_APP_URL: appUrl }).product,
    ).toBe("saudade.example");
  });
});

describe("Resend", () => {
  const sender = (answer: () => Promise<Response>) => {
    const calls: Array<{ url: string; headers: Record<string, string>; body: unknown }> = [];
    const mailer = resendMailer({
      apiKey: "re_test",
      from,
      appUrl,
      log,
      fetchImpl: ((url: string, init: RequestInit) => {
        calls.push({
          url,
          headers: init.headers as Record<string, string>,
          body: JSON.parse(init.body as string),
        });
        return answer();
      }) as unknown as typeof fetch,
    });
    return { mailer, calls };
  };

  it("sends the letter with its files, from the host's name, with their address for answers", async () => {
    const { mailer, calls } = sender(async () => new Response("{}", { status: 200 }));
    await mailer.send(confirmation);
    expect(calls[0]?.url).toBe("https://api.resend.com/emails");
    expect(calls[0]?.headers.authorization).toBe("Bearer re_test");
    expect(calls[0]?.body).toMatchObject({
      from: '"Maison Sœur" <no-reply@otabridge.example>',
      to: ["clara@example.com"],
      subject: "C'est réservé\u00a0: Loft d'Alfama, 12–21 avril",
      reply_to: "bonjour@maison.example",
      headers: { "Auto-Submitted": "auto-generated" },
      attachments: [
        {
          filename: "OTA-7K2M9Q.ics",
          content: btoa("BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n"),
          content_type: "text/calendar; charset=utf-8; method=PUBLISH",
        },
      ],
    });
    const { html, text } = calls[0]!.body as { html: string; text: string };
    expect(html).toContain("Votre séjour est réservé");
    expect(text).toContain("https://app.example.com/guest?token=abc");
  });

  it("a refusal is final, a busy or silent service is worth another try", async () => {
    const refused = sender(async () => new Response("{}", { status: 422 }));
    await expect(refused.mailer.send(confirmation)).rejects.toThrow("422");
    await expect(refused.mailer.send(confirmation)).rejects.not.toBeInstanceOf(TransientError);
    for (const answer of [
      async () => new Response("{}", { status: 429 }),
      async () => new Response("{}", { status: 503 }),
      () => Promise.reject(new Error("socket hang up")),
    ])
      await expect(sender(answer).mailer.send(confirmation)).rejects.toBeInstanceOf(TransientError);
  });
});

/** The least of a mail server: takes one mail at a time and keeps what it was given. */
function mailServer(say: { rcpt?: string } = {}) {
  const got: Array<{ from: string; to: string; data: string }> = [];
  const server = createServer((socket) => {
    let buffer = "";
    let mail = { from: "", to: "", data: "" };
    let inData = false;
    socket.setEncoding("utf8");
    socket.write("220 test ESMTP\r\n");
    socket.on("error", () => socket.destroy());
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      for (;;) {
        if (inData) {
          const end = buffer.indexOf("\r\n.\r\n");
          if (end < 0) return;
          mail.data = buffer.slice(0, end);
          buffer = buffer.slice(end + 5);
          inData = false;
          got.push(mail);
          mail = { from: "", to: "", data: "" };
          socket.write("250 taken\r\n");
          continue;
        }
        const eol = buffer.indexOf("\r\n");
        if (eol < 0) return;
        const line = buffer.slice(0, eol);
        buffer = buffer.slice(eol + 2);
        const word = line.slice(0, 4).toUpperCase();
        if (word === "EHLO" || word === "HELO") socket.write("250 test\r\n");
        else if (word === "MAIL") {
          mail.from = /<(.*?)>/.exec(line)?.[1] ?? "";
          socket.write("250 ok\r\n");
        } else if (word === "RCPT") {
          mail.to = /<(.*?)>/.exec(line)?.[1] ?? "";
          socket.write(`${say.rcpt ?? "250 ok"}\r\n`);
        } else if (word === "DATA") {
          inData = true;
          socket.write("354 go on\r\n");
        } else if (word === "QUIT") {
          socket.end("221 bye\r\n");
        } else socket.write("250 ok\r\n");
      }
    });
  });
  return { server, got };
}

describe("SMTP", () => {
  let running: Server | null = null;
  afterEach(() => new Promise<void>((done) => (running ? running.close(() => done()) : done())));

  const start = async (server: Server): Promise<string> => {
    running = server;
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    return `smtp://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  };

  it("hands the letter to the mail server: both versions, the calendar file, the names", async () => {
    const { server, got } = mailServer();
    const mailer = smtpMailer({ url: await start(server), from, appUrl, log });
    await mailer.send(confirmation);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ from: "no-reply@otabridge.example", to: "clara@example.com" });
    const { data } = got[0]!;
    expect(data).toMatch(/^From: .*<no-reply@otabridge\.example>/m);
    expect(data).toMatch(/^Reply-To: bonjour@maison\.example/m);
    expect(data).toMatch(/^Auto-Submitted: auto-generated/m);
    expect(data).toContain("Content-Type: text/plain; charset=utf-8");
    expect(data).toContain("Content-Type: text/html; charset=utf-8");
    expect(data).toMatch(/Content-Type: text\/calendar;[^]*?name=OTA-7K2M9Q\.ics/);
  });

  it("tells a refusal from a server that is only busy", async () => {
    const busy = mailServer({ rcpt: "451 try later" });
    const busyUrl = await start(busy.server);
    await expect(
      smtpMailer({ url: busyUrl, from, appUrl, log }).send(confirmation),
    ).rejects.toBeInstanceOf(TransientError);
    await new Promise<void>((done) => busy.server.close(() => done()));
    // nobody listens there any more
    await expect(
      smtpMailer({ url: busyUrl, from, appUrl, log }).send(confirmation),
    ).rejects.toBeInstanceOf(TransientError);
    const no = mailServer({ rcpt: "550 no such mailbox" });
    const failure = smtpMailer({ url: await start(no.server), from, appUrl, log }).send(
      confirmation,
    );
    await expect(failure).rejects.toThrow("550");
    await expect(failure).rejects.not.toBeInstanceOf(TransientError);
  });
});

describe("which transport", () => {
  it("sends only when a real transport is fully set up", () => {
    const config = (env: Record<string, string>) => loadConfig({ PMS_ENV: "test", ...env });
    expect(sendsMail(config({}))).toBe(false);
    expect(sendsMail(config({ MAIL_TRANSPORT: "smtp" }))).toBe(false);
    expect(sendsMail(config({ MAIL_TRANSPORT: "smtp", SMTP_URL: "smtp://localhost" }))).toBe(true);
    expect(sendsMail(config({ MAIL_TRANSPORT: "resend", RESEND_API_KEY: "re_x" }))).toBe(true);
    expect(() => selectMailer(config({ MAIL_TRANSPORT: "smtp" }), log)).not.toThrow();
  });
});

describe("every mail the product sends has a letter", () => {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory()
        ? files(join(dir, e.name))
        : /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)
          ? [join(dir, e.name)]
          : [],
    );

  it("knows each template named in the code", () => {
    const sources = ["packages", "apps"].flatMap((group) =>
      readdirSync(join(root, group)).flatMap((name) => {
        try {
          return files(join(root, group, name, "src"));
        } catch {
          return [];
        }
      }),
    );
    const named = sources.flatMap((f) =>
      [
        ...readFileSync(f, "utf8").matchAll(/\b(?:template: |mail\(|letter\.write\()"([a-z_]+)"/g),
      ].map((m) => m[1]!),
    );
    // the search finds something, in every way the code names one
    expect(named).toEqual(
      expect.arrayContaining(["magic_link", "booking_cancelled", "payment_received"]),
    );
    expect([...new Set(named)].filter((t) => !MAIL_TEMPLATES.includes(t))).toEqual([]);
  });
});
