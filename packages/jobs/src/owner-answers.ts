import { asSystem, ownerThread, type Db } from "@pms/db";
import type { Mailer } from "@pms/core";

/**
 * An answer to an owner who questioned a statement (spec 17 PORT-2): it goes out by mail, with the way
 * to the statement, where the conversation stands too. Returns what the delivery is filed under.
 */
export async function answerOwner(
  deps: { db: Db; mailer?: Mailer; appUrl?: string },
  orgId: string,
  m: { id: string; threadId: string; body: string },
): Promise<string> {
  const to = await asSystem(deps.db, orgId, (tx) => ownerThread(tx, m.threadId));
  if (!to) throw new Error("no statement belongs to this conversation");
  // an owner without an address still reads it on the statement's page
  if (!to.ownerEmail) return `page:${m.id}`;
  if (!deps.mailer) throw new Error("no mail transport for owners");
  await deps.mailer.send({
    to: to.ownerEmail,
    template: "owner_message",
    locale: to.locale,
    params: {
      period: to.periodFrom.slice(0, 7),
      property: to.propertyTitle,
      body: m.body,
      portalUrl: `${deps.appUrl ?? ""}/owner/statements/${to.statementId}`,
    },
    ...(to.contactEmail ? { replyTo: to.contactEmail } : {}),
    key: `message:${m.id}`,
  });
  return `mail:${m.id}`;
}
