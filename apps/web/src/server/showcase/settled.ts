import { sql, type Tx } from "@pms/db";

/** What the sample says has happened has happened: no job does it, or tells anybody, a second time. */
export const settled = (
  tx: Tx,
  orgId: string,
  type: "message.deliver" | "account.mail",
): Promise<unknown> =>
  tx.execute(
    sql`update outbox_event set published_at = now() where org_id = ${orgId} and type = ${type} and published_at is null`,
  );

/** The letters written so far are with their guests: nobody carries them to a channel once more. */
export async function lettersAreOut(tx: Tx, orgId: string): Promise<void> {
  await tx.execute(
    sql`update message set delivery_state = 'sent' where org_id = ${orgId} and delivery_state = 'queued'`,
  );
  await settled(tx, orgId, "message.deliver");
}
