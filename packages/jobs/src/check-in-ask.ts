import { interpolate, providerCode } from "@pms/core";
import { DrizzleMessagingRepository, type Tx } from "@pms/db";
import { checkInMessage } from "./check-in-text.js";
import {
  checkInFor,
  CheckInError,
  checkInLink,
  type CheckInDeps,
  type StayCheckIn,
} from "./check-in.js";
import { guestLanguageOf } from "./stay-extra-phrases.js";

/**
 * Why nobody writes to this guest about their check-in: it is done, the booking was cancelled,
 * the listing asks for nothing, the channel they booked on allows no form of ours, or they
 * booked directly and left no email address.
 */
export type NotAsked = "done" | "cancelled" | "nothing" | "channel" | "no_address";
export function notAsked(c: StayCheckIn): NotAsked | null {
  if (c.row.status === "cancelled") return "cancelled";
  const { progress, mayLink, leftOut } = c.view;
  if (!mayLink && (progress.steps.length > 0 || leftOut.length > 0)) return "channel";
  if (progress.steps.length === 0) return "nothing";
  if (progress.done) return "done";
  return providerCode(c.row.channel) === "direct" && !c.row.stay.known[0]?.email
    ? "no_address"
    : null;
}

/**
 * What the team writes to a guest, in the guest's language: an invitation as long as they never
 * got the link, a reminder afterwards.
 */
export function askText(c: StayCheckIn, link: string): string {
  const { guestName, guestLanguage, linkSentAt, propertyTitle, stay } = c.row;
  const body = checkInMessage(
    guestLanguageOf(guestLanguage),
    linkSentAt === null ? "invite" : "remind",
    c.view.held,
  );
  return interpolate(body, {
    guest: { first_name: stay.known[0]?.firstName ?? guestName },
    property: { name: propertyTitle },
    stay: { check_in: link },
  }).text;
}

/**
 * The team asks one guest to check in online (spec 10 §10.6a): the same words as the ready-made
 * messages, with this stay's own link, in the conversation of the booking. Only queued here;
 * delivering it is a step of its own, as for every message.
 */
export async function askForCheckIn(
  deps: CheckInDeps,
  tx: Tx,
  orgId: string,
  bookingId: string,
  userId: string | null,
): Promise<{ messageId: string; threadId: string; text: string }> {
  const c = await checkInFor(deps, tx, orgId, bookingId);
  if (!c) throw new CheckInError("not_found", "Booking not found");
  const why = notAsked(c);
  if (why) throw new CheckInError("not_asked", `No check-in to ask for: ${why}`);
  const link = await checkInLink(deps, tx, orgId, c);
  const messaging = new DrizzleMessagingRepository(tx, orgId, deps.crypto);
  const threadId = await messaging.threadOf(bookingId);
  if (!link || !threadId)
    throw new CheckInError("not_asked", "There is no way to write to this guest");
  const text = askText(c, link);
  const messageId = await messaging.queueGuestMessage(threadId, {
    authorType: "staff",
    authorId: userId,
    body: text,
    sentAt: deps.clock.now().toString(),
  });
  return { messageId, threadId, text };
}
