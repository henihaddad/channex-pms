import type { Mailer } from "@pms/core";

/**
 * Test-only hooks, enabled by PMS_TEST_HOOKS=1 and never in production. The
 * recording mailer keeps the last mails in memory so end-to-end tests can read
 * invitation and magic-link tokens the way a mailbox would.
 */
export function testHooksEnabled(): boolean {
  return process.env.PMS_TEST_HOOKS === "1" && process.env.PMS_ENV !== "production";
}

type Mail = Parameters<Mailer["send"]>[0];

/** What would have gone to a push service, sealed: only the browser that it is for can open it. */
export interface SentPush {
  endpoint: string;
  topic: string | null;
  /** In base64. */
  body: string;
}

declare global {
  var __pmsSentMail: Mail[] | undefined;
  var __pmsSentPushes: SentPush[] | undefined;
}

/** Shared through globalThis: Next bundles each route separately, so module state would not be. */
export const sentMail: Mail[] = (globalThis.__pmsSentMail ??= []);

export const sentPushes: SentPush[] = (globalThis.__pmsSentPushes ??= []);

/** Stands in for the push services; an address that ends in "gone" is one they no longer know. */
export const recordingPush: typeof fetch = async (input, init) => {
  const endpoint = input instanceof Request ? input.url : input.toString();
  if (endpoint.endsWith("gone")) return new Response(null, { status: 410 });
  const sent = new Request(endpoint, init);
  sentPushes.push({
    endpoint,
    topic: sent.headers.get("topic"),
    body: Buffer.from(await sent.arrayBuffer()).toString("base64"),
  });
  if (sentPushes.length > 200) sentPushes.shift();
  return new Response(null, { status: 201 });
};

export function recordingMailer(inner: Mailer): Mailer {
  return {
    send: async (mail) => {
      sentMail.push(mail);
      if (sentMail.length > 200) sentMail.shift();
      await inner.send(mail);
    },
  };
}
