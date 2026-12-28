/** What a phone can ring for (spec 09 §9.13). */
export type RingKind = "booking" | "change" | "message" | "notice";

/** What somebody wants to be told on their phone, and when not to be woken for it. */
export interface PhoneSetting {
  /** A booking came in. */
  bookings: boolean;
  /** Dates or the price of one changed, or it was cancelled. */
  changes: boolean;
  /** A guest waits for an answer that nobody and nothing has given yet. */
  messages: boolean;
  /** Everything else the product writes to this person about. */
  notices: boolean;
  /** The names of guests and what they write, where a locked phone shows them. */
  names: boolean;
  /** Hours on the clock of `timezone`, "22:00" to "07:00"; null for none. */
  quiet: { from: string; to: string } | null;
  timezone: string;
}

/** Before anybody chose: told about everything that needs somebody, and left to sleep. */
export const NEW_PHONE: Omit<PhoneSetting, "timezone"> = {
  bookings: true,
  changes: true,
  messages: true,
  notices: true,
  names: true,
  quiet: { from: "22:00", to: "07:00" },
};

/** What the browser on a phone hands over so that it can be rung (W3C Push API). */
export interface PushSubscriptionKeys {
  /** The address at the push service of whoever made the browser. */
  endpoint: string;
  /** Its public key and its secret, base64url: only that browser can read what is sent. */
  p256dh: string;
  auth: string;
}

export interface PushMessage {
  /** What the phone shows, as JSON; it leaves encrypted (RFC 8291). */
  body: string;
  /** A newer message on the same topic takes the place of one that has not arrived yet. */
  topic: string;
  /** How long it is worth delivering to a phone that is switched off. */
  ttlSeconds: number;
}

/**
 * sent: the push service has it. gone: that browser is not there any more, for good. later: try
 * again. refused: they do not want this from us, and asking again changes nothing.
 */
export type PushOutcome = "sent" | "gone" | "later" | "refused";

/** Rings a phone or a browser through its push service (spec 09 §9.13). */
export interface PushSender {
  /** Our public key, base64url: a browser accepts messages signed with this one only. */
  publicKey(): Promise<string>;
  send(to: PushSubscriptionKeys, message: PushMessage): Promise<PushOutcome>;
}

/** For tests and the demo: keeps what would have been sent. */
export class FakePushSender implements PushSender {
  readonly sent: { to: PushSubscriptionKeys; message: PushMessage }[] = [];
  /** What the next ones answer, by the end of their address. */
  readonly answers = new Map<string, PushOutcome>();

  publicKey(): Promise<string> {
    return Promise.resolve("fake-public-key");
  }

  send(to: PushSubscriptionKeys, message: PushMessage): Promise<PushOutcome> {
    const planned = [...this.answers].find(([end]) => to.endpoint.endsWith(end))?.[1] ?? "sent";
    if (planned === "sent") this.sent.push({ to, message });
    return Promise.resolve(planned);
  }
}
