import type { Mailer } from "@pms/core";
import type { Logger } from "pino";
import type { Config } from "./config.js";
import { renderMail } from "./mail/compose.js";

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

/** `OTAbridge <no-reply@…>` with the property's name in front when a guest is the reader. */
export function fromLine(configured: string, sender: string): string {
  const address = /<([^<>]+)>/.exec(configured)?.[1] ?? configured.trim();
  const name = sender.replace(/["<>\\\s]+/g, " ").trim();
  return name ? `"${name}" <${address}>` : address;
}

/**
 * Resend over HTTPS: the transport that runs anywhere `fetch` does, Cloudflare Workers included.
 * Body fields and the idempotency header: https://resend.com/docs/api-reference/emails/send-email
 */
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
      const m = renderMail(mail, opts.appUrl);
      const res = await doFetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          authorization: `Bearer ${opts.apiKey}`,
          "content-type": "application/json",
          ...(mail.key ? { "Idempotency-Key": mail.key.slice(0, 256) } : {}),
        },
        body: JSON.stringify({
          from: fromLine(opts.from, m.sender),
          to: [mail.to],
          subject: m.subject,
          html: m.html,
          text: m.text,
          ...(mail.replyTo ? { reply_to: mail.replyTo } : {}),
          ...(m.attachments.length
            ? {
                attachments: m.attachments.map((a) => ({
                  filename: a.filename,
                  content: a.base64,
                  content_type: a.contentType,
                })),
              }
            : {}),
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

/** The transport the configuration names; console unless a real one is fully configured. */
export function selectMailer(config: Config, log: Logger): Mailer {
  if (config.MAIL_TRANSPORT === "resend" && config.RESEND_API_KEY)
    return resendMailer({
      apiKey: config.RESEND_API_KEY,
      from: config.MAIL_FROM,
      appUrl: config.NEXT_PUBLIC_APP_URL,
      log,
    });
  if (config.MAIL_TRANSPORT !== "console")
    log.warn({ transport: config.MAIL_TRANSPORT }, "mail.transport.unconfigured: using console");
  return consoleMailer(log);
}
