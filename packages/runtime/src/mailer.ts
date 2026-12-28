import {
  TransientError,
  writeMail,
  type MailHouse,
  type Mailer,
  type WrittenMail,
  withoutEnding,
} from "@pms/core";
import type { Transporter } from "nodemailer";
import type { Logger } from "pino";
import type { Config } from "./config.js";

/** Development transport: logs the template and params (tokens included) so flows can be exercised locally. */
export function consoleMailer(log: Logger): Mailer {
  return {
    send: async (mail) => {
      log.info(
        {
          mail: {
            to: "[redacted]",
            template: mail.template,
            locale: mail.locale,
            params: mail.params,
          },
        },
        "mail.send",
      );
    },
  };
}

/** Records sent mail for tests. */
export function memoryMailer() {
  const sent: Parameters<Mailer["send"]>[0][] = [];
  const mailer: Mailer = {
    send: async (m) => {
      sent.push(m);
    },
  };
  return { mailer, sent };
}

/** `MAIL_FROM` taken apart: "OTAbridge <no-reply@otabridge.com>" or an address alone. */
export function mailAddress(from: string): { name: string; address: string } {
  const whole = from.trim();
  const at = whole.lastIndexOf("<");
  const address = whole.slice(at + 1, -1).trim();
  if (at < 0 || !whole.endsWith(">") || address === "") return { name: "", address: whole };
  return { name: whole.slice(0, at).replaceAll('"', "").trim(), address };
}

/** The name on a letter with the address of the server: `"Saudade Stays" <no-reply@otabridge.com>`. */
const fromLine = (name: string, address: string): string =>
  name ? `"${name.replace(/["\\]/g, "")}" <${address}>` : address;

/** What the letters are written for: this server's address, and its own name on its own letters. */
export function mailHouse(config: Pick<Config, "MAIL_FROM" | "NEXT_PUBLIC_APP_URL">): MailHouse {
  const { name, address } = mailAddress(config.MAIL_FROM);
  return {
    appUrl: withoutEnding(config.NEXT_PUBLIC_APP_URL, "/"),
    product: name || address.split("@")[1] || address,
  };
}

/** A machine wrote it: no "out of office" is wanted back (RFC 3834). A person's message may get one. */
const headersOf = (m: WrittenMail): Record<string, string> =>
  m.personal ? {} : { "Auto-Submitted": "auto-generated" };

const TIMEOUT_MS = 15_000;

/** Resend over HTTPS: the transport that runs anywhere `fetch` does, Cloudflare Workers included. */
export function resendMailer(opts: {
  apiKey: string;
  from: string;
  appUrl: string;
  log: Logger;
  fetchImpl?: typeof fetch;
}): Mailer {
  const doFetch = opts.fetchImpl ?? fetch;
  const { address } = mailAddress(opts.from);
  const house = mailHouse({ MAIL_FROM: opts.from, NEXT_PUBLIC_APP_URL: opts.appUrl });
  return {
    send: async (mail) => {
      const m = writeMail(mail, house);
      let res: Response;
      try {
        // https://resend.com/docs/api-reference/emails/send-email
        res = await doFetch("https://api.resend.com/emails", {
          method: "POST",
          headers: { authorization: `Bearer ${opts.apiKey}`, "content-type": "application/json" },
          body: JSON.stringify({
            from: fromLine(m.fromName, address),
            to: [mail.to],
            subject: m.subject,
            html: m.html,
            text: m.text,
            headers: headersOf(m),
            ...(m.replyTo ? { reply_to: m.replyTo } : {}),
            ...(m.files.length > 0
              ? {
                  attachments: m.files.map((f) => ({
                    filename: f.filename,
                    content: f.content,
                    content_type: f.contentType,
                  })),
                }
              : {}),
          }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (e) {
        opts.log.error({ template: mail.template, err: String(e) }, "mail.send.failed");
        throw new TransientError("mail service unreachable");
      }
      if (!res.ok) {
        opts.log.error({ status: res.status, template: mail.template }, "mail.send.failed");
        const message = `mail transport failed: ${String(res.status)}`;
        throw res.status === 429 || res.status >= 500
          ? new TransientError(message)
          : new Error(message);
      }
      opts.log.info({ template: mail.template, locale: mail.locale }, "mail.sent");
    },
  };
}

/** What a mail server says when it may work a moment later: no answer, or an SMTP 4xx. */
const passing = (e: unknown): boolean => {
  const { code, responseCode } = (e ?? {}) as { code?: string; responseCode?: number };
  if (responseCode) return responseCode >= 400 && responseCode < 500;
  return ["ECONNECTION", "ETIMEDOUT", "EDNS", "ESOCKET", "ECONNRESET", "ECONNREFUSED"].includes(
    code ?? "",
  );
};

/**
 * The install's own mail server, from `SMTP_URL` (`smtps://user:password@mail.example.com`,
 * `smtp://…:587`). The library needs sockets, so it is loaded with the first mail and left out of
 * the Cloudflare build (shims/nodemailer).
 */
export function smtpMailer(opts: {
  url: string;
  from: string;
  appUrl: string;
  log: Logger;
}): Mailer {
  const { address } = mailAddress(opts.from);
  const house = mailHouse({ MAIL_FROM: opts.from, NEXT_PUBLIC_APP_URL: opts.appUrl });
  let transport: Promise<Transporter> | null = null;
  const open = (): Promise<Transporter> => {
    transport ??= import("nodemailer").then(({ createTransport }) =>
      createTransport({
        url: opts.url,
        connectionTimeout: TIMEOUT_MS,
        greetingTimeout: TIMEOUT_MS,
        socketTimeout: 60_000,
        // a letter never reads a file of the server or fetches an address
        disableFileAccess: true,
        disableUrlAccess: true,
      }),
    );
    transport.catch(() => (transport = null));
    return transport;
  };
  return {
    send: async (mail) => {
      const m = writeMail(mail, house);
      try {
        await (
          await open()
        ).sendMail({
          from: { name: m.fromName, address },
          to: mail.to,
          subject: m.subject,
          html: m.html,
          text: m.text,
          headers: headersOf(m),
          ...(m.replyTo ? { replyTo: m.replyTo } : {}),
          attachments: m.files.map((f) => ({
            filename: f.filename,
            content: Buffer.from(f.content, "base64"),
            contentType: f.contentType,
          })),
        });
      } catch (e) {
        // the server's own words may name the recipient: the log keeps the code only
        const { code, responseCode } = e as { code?: string; responseCode?: number };
        opts.log.error({ template: mail.template, code, responseCode }, "mail.send.failed");
        const message = `mail server refused: ${String(responseCode ?? code ?? "unknown")}`;
        throw passing(e) ? new TransientError(message) : new Error(message);
      }
      opts.log.info({ template: mail.template, locale: mail.locale }, "mail.sent");
    },
  };
}

/** Does this server send mail, or only write it in its log? */
export const sendsMail = (config: Config): boolean =>
  (config.MAIL_TRANSPORT === "resend" && !!config.RESEND_API_KEY) ||
  (config.MAIL_TRANSPORT === "smtp" && !!config.SMTP_URL);

/** The transport the configuration names; console unless a real one is fully configured. */
export function selectMailer(config: Config, log: Logger): Mailer {
  const common = { from: config.MAIL_FROM, appUrl: config.NEXT_PUBLIC_APP_URL, log };
  if (config.MAIL_TRANSPORT === "resend" && config.RESEND_API_KEY)
    return resendMailer({ ...common, apiKey: config.RESEND_API_KEY });
  if (config.MAIL_TRANSPORT === "smtp" && config.SMTP_URL)
    return smtpMailer({ ...common, url: config.SMTP_URL });
  if (config.MAIL_TRANSPORT !== "console")
    log.warn({ transport: config.MAIL_TRANSPORT }, "mail.transport.unconfigured: using console");
  return consoleMailer(log);
}
