import { sql } from "drizzle-orm";
import { Id, readNotice } from "@pms/core";
import { rawRows, type Tx } from "../tenant.js";

/** Persist-first webhook store (HOOK-1, HOOK-2). Returns false when the dedupe key was already seen. */
export async function storeInboundWebhook(
  tx: Tx,
  input: { orgId: string; propertyId: string; event: string; payload: unknown; dedupeKey: string },
): Promise<{ id: string; fresh: boolean }> {
  const id = Id.next();
  const rows = await rawRows<{ id: string }>(
    tx,
    sql`
    insert into inbound_webhook (id, org_id, property_id, event, payload, dedupe_key)
    values (${id}, ${input.orgId}, ${input.propertyId}, ${input.event}, ${JSON.stringify(input.payload)}::jsonb, ${input.dedupeKey})
    on conflict (dedupe_key) do nothing returning id`,
  );
  return rows.length ? { id, fresh: true } : { id: "", fresh: false };
}

/** What is kept of a webhook, for the few whose text is the news (a removal date, a channel's id). */
export async function readInboundWebhook(
  tx: Tx,
  id: string,
): Promise<{ event: string; propertyId: string; payload: Record<string, unknown> } | null> {
  const [r] = await rawRows<{
    event: string;
    property_id: string;
    payload: Record<string, unknown>;
  }>(tx, sql`select event, property_id, payload from inbound_webhook where id = ${id}`);
  return r ? { event: r.event, propertyId: r.property_id, payload: r.payload } : null;
}

/**
 * What an `ari` notice listed has been held against our own calendar once it is processed; the lists
 * are long and there is one for every push, so they go.
 */
export async function markWebhook(
  tx: Tx,
  id: string,
  state: "processed" | "failed" | "dead",
  error?: string,
): Promise<void> {
  await tx.execute(
    sql`update inbound_webhook set state = ${state}, attempts = attempts + 1, last_error = ${error ?? null},
          processed_at = case when ${state} = 'processed' then now() else processed_at end,
          payload = case when ${state} = 'processed' and event = 'ari' then payload - 'payload' else payload end
        where id = ${id}`,
  );
}

/**
 * Notices from before 0040 were kept whole, a guest's words and all. At most `limit` of them are made
 * like the ones received today; how many they were.
 */
export async function trimOldWebhooks(tx: Tx, limit: number): Promise<number> {
  const old = await rawRows<{ id: string; state: string; body: string }>(
    tx,
    sql`select id, state, payload::text as body from inbound_webhook where payload ? 'property_id' limit ${limit} for update skip locked`,
  );
  if (old.length === 0) return 0;
  const rows = old.map(({ id, state, body }) => {
    const notice = readNotice(body, Buffer.byteLength(body));
    const { payload, ...rest } = notice?.kept ?? {};
    const over = state === "processed" && notice?.kind === "ari";
    return { id, payload: over || payload === undefined ? rest : { ...rest, payload } };
  });
  await tx.execute(sql`
    update inbound_webhook w set payload = x.payload
    from jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) as x(id uuid, payload jsonb) where w.id = x.id`);
  return old.length;
}

/** Resolve the receiver path token to (org, property, secret). Runs without a tenant (the token is the credential). */
export async function resolveWebhookToken(
  executor: { execute(q: ReturnType<typeof sql>): Promise<unknown> },
  token: string,
): Promise<{ orgId: string; propertyId: string; secretEnc: string | null } | null> {
  const rows = await rawRows<{
    org_id: string;
    property_id: string;
    webhook_secret_enc: string | null;
  }>(
    executor,
    sql`select org_id, property_id, webhook_secret_enc from resolve_webhook_token(${token})`,
  );
  const r = rows[0];
  return r ? { orgId: r.org_id, propertyId: r.property_id, secretEnc: r.webhook_secret_enc } : null;
}
