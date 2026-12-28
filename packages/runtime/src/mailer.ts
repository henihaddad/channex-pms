import type { Mailer } from "@pms/core";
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
            ...(mail.files ? { files: mail.files.map((f) => f.name) } : {}),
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

type Mail = Parameters<Mailer["send"]>[0];

const SUBJECTS: Record<string, string> = {
  magic_link: "Your sign-in link",
  invitation: "You have been invited",
  booking_confirmation: "Your booking is confirmed",
  booking_abandoned: "Your stay is still available",
  guest_message: "New message about your stay",
  owner_statement: "Your owner statement is ready",
  scheduled_report: "Your scheduled report",
  billing_payment_failed: "Payment failed",
  billing_dunning: "Action needed on your subscription",
  billing_suspended: "Your account has been suspended",
  break_glass_notice: "Support access notice",
};

const HIDDEN = new Set(["token"]);

/** The action link of a template, when it has one. Links carry the tokens; the body never repeats them. */
function linkFor(mail: Mail, appUrl: string): string | undefined {
  switch (mail.template) {
    case "magic_link":
      return `${appUrl}/api/v1/auth/magic?token=${encodeURIComponent(mail.params.token ?? "")}`;
    case "invitation":
      return `${appUrl}/invite/${mail.params.orgId ?? ""}/${mail.params.token ?? ""}`;
    default:
      return mail.params.portalUrl ?? mail.params.url;
  }
}

/**
 * Plain-text rendering shared by every HTTPS transport. A letter to a guest arrives written, in
 * their language (spec 10 §10.6: `subject` and `text`); the rest is for the people who work here
 * and gets its words from the template (Q10).
 */
export function renderMail(mail: Mail, appUrl: string): { subject: string; text: string } {
  if (mail.params.subject && mail.params.text)
    return { subject: oneLine(mail.params.subject), text: mail.params.text };
  const subject = SUBJECTS[mail.template] ?? mail.template.replace(/_/g, " ");
  const link = linkFor(mail, appUrl);
  const lines = Object.entries(mail.params)
    .filter(([k]) => !HIDDEN.has(k) && k !== "url" && k !== "portalUrl")
    .map(([k, v]) => `${k}: ${v}`);
  const text = [subject, "", ...lines, ...(link ? ["", link] : [])].join("\n");
  return { subject, text };
}

/** A property's name goes into the subject, and a subject is one line. */
const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim();

/** Files as Resend takes them: a name and the bytes in Base64. */
const attachments = (mail: Mail): Array<{ filename: string; content: string }> =>
  (mail.files ?? []).map((f) => ({
    filename: f.name,
    content: (typeof f.content === "string"
      ? Buffer.from(f.content, "utf8")
      : Buffer.from(f.content)
    ).toString("base64"),
  }));

/** Resend over HTTPS: the transport that runs anywhere `fetch` does, Cloudflare Workers included. */
export function resendMailer(opts: {
  apiKey: string;
  from: string;
  appUrl: string;
  log: Logger;
  fetchImpl?: typeof fetch;
}): Mailer {
  const doFetch = opts.fetchImpl ?? fetch;
  return {
    send: async (mail) => {
      const { subject, text } = renderMail(mail, opts.appUrl);
      const files = attachments(mail);
      const res = await doFetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { authorization: `Bearer ${opts.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          from: opts.from,
          to: [mail.to],
          subject,
          text,
          ...(mail.html ? { html: mail.html } : {}),
          ...(files.length ? { attachments: files } : {}),
        }),
      });
      if (!res.ok) {
        opts.log.error({ status: res.status, template: mail.template }, "mail.send.failed");
        throw new Error(`mail transport failed: ${String(res.status)}`);
      }
      opts.log.info({ template: mail.template, locale: mail.locale }, "mail.sent");
    },
  };
}

/**
 * An address no mail server will ever accept: the domains RFC 2606 and RFC 6761 reserve for
 * documentation and tests. Every guest and owner of a sample portfolio (spec 12 §12.3b) has one.
 */
export function isReservedAddress(address: string): boolean {
  const domain = address.trim().toLowerCase().split("@").at(-1)?.replace(/>$/, "") ?? "";
  return (
    /(^|\.)(example|test|invalid|localhost)$/.test(domain) ||
    /(^|\.)example\.(com|net|org)$/.test(domain)
  );
}

/** Mail to a reserved address is dropped here, so made-up people cost no bounce and no reputation. */
export function skipReserved(mailer: Mailer, log: Logger): Mailer {
  return {
    send: async (mail) => {
      if (isReservedAddress(mail.to)) {
        log.info({ template: mail.template }, "mail.skipped.reserved_address");
        return;
      }
      await mailer.send(mail);
    },
  };
}

/** The transport the configuration names; console unless a real one is fully configured. */
export function selectMailer(config: Config, log: Logger): Mailer {
  if (config.MAIL_TRANSPORT === "resend" && config.RESEND_API_KEY)
    return skipReserved(
      resendMailer({
        apiKey: config.RESEND_API_KEY,
        from: config.MAIL_FROM,
        appUrl: config.NEXT_PUBLIC_APP_URL,
        log,
      }),
      log,
    );
  if (config.MAIL_TRANSPORT !== "console")
    log.warn({ transport: config.MAIL_TRANSPORT }, "mail.transport.unconfigured: using console");
  return consoleMailer(log);
}
