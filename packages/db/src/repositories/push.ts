import { sql } from "drizzle-orm";
import { Id, type Crypto, type PushKey, type PushTarget } from "@pms/core";
import { isoAt, rawRows, uuids, type Tx } from "../tenant.js";

/** A browser or phone of somebody's, as their settings list it. */
export interface DeviceRow {
  id: string;
  name: string;
  /** Null for one that came with a link of its person's own. */
  sessionId: string | null;
  createdAt: string;
  lastUsedAt: string | null;
}
export interface DeviceTarget extends PushTarget {
  id: string;
  userId: string;
}

/** A push service that says no this many times in a row will not say yes: the device is forgotten. */
const REFUSALS = 5;

/**
 * Device `d` still shows what comes in: its person is signed in on it, or came with a link that
 * opens something to this day (spec 02 RBAC-13). Such a link is read in its own organization only.
 */
export const LISTENING = sql`case when d.session_id is null
  then exists (select 1 from personal_link l where l.user_id = d.user_id)
  else exists (select 1 from session s where s.id = d.session_id and s.revoked_at is null and s.expires_at > now()) end`;

/**
 * The devices that show notices, and the key they are sent with (spec 09 §9.11). Global like the
 * sessions they hang on: readable from every transaction, so every method names the person.
 */
export class DrizzlePushRepository {
  constructor(
    private readonly tx: Tx,
    private readonly crypto: Pick<Crypto, "open" | "seal" | "sha256Hex">,
  ) {}

  /**
   * This browser shows this person's notices from now on, and nobody else's: whoever used it
   * before keeps nothing on it.
   */
  async add(d: {
    userId: string;
    sessionId: string | null;
    target: PushTarget;
    name: string;
    /** The address this browser had before, if it says so. */
    was?: string;
  }): Promise<string> {
    const sealed = await this.crypto.seal(JSON.stringify(d.target));
    // a browser has one address: an older one, of the same sign-in or of the same phone behind a
    // link, is not listened to any more
    const hash = this.crypto.sha256Hex(d.target.endpoint);
    const older =
      d.sessionId === null
        ? sql`user_id = ${d.userId} and session_id is null and endpoint_hash = ${this.crypto.sha256Hex(d.was ?? "")}`
        : sql`session_id = ${d.sessionId}`;
    await this.tx.execute(sql`delete from push_device where ${older} and endpoint_hash <> ${hash}`);
    const [r] = await rawRows<{ id: string }>(
      this.tx,
      sql`insert into push_device (id, user_id, session_id, endpoint_hash, subscription_enc, name)
          values (${Id.next()}, ${d.userId}, ${d.sessionId}, ${hash}, ${sealed}, ${d.name})
          on conflict (endpoint_hash) do update set user_id = excluded.user_id, session_id = excluded.session_id,
            subscription_enc = excluded.subscription_enc, name = excluded.name, failures = 0
          returning id`,
    );
    return r!.id;
  }

  /** The devices this person still is signed in on, or came to with their link. */
  async of(userId: string): Promise<DeviceRow[]> {
    return rawRows(
      this.tx,
      sql`select d.id, d.name, d.session_id as "sessionId", ${isoAt(sql`d.created_at`)} as "createdAt", ${isoAt(sql`d.last_used_at`)} as "lastUsedAt"
        from push_device d where d.user_id = ${userId} and ${LISTENING} order by d.created_at`,
    );
  }

  /**
   * Whether this browser is one of theirs still, and was not switched off from another one: by the
   * sign-in it has, or by its address where it came with a link.
   */
  async knows(d: { userId: string; sessionId: string | null; endpoint: string }): Promise<boolean> {
    const here =
      d.sessionId === null
        ? sql`d.session_id is null and d.endpoint_hash = ${this.crypto.sha256Hex(d.endpoint)}`
        : sql`d.session_id = ${d.sessionId}`;
    const found = await rawRows(
      this.tx,
      sql`select 1 from push_device d where d.user_id = ${d.userId} and ${here} and ${LISTENING} limit 1`,
    );
    return found.length > 0;
  }

  async targets(userIds: readonly string[]): Promise<DeviceTarget[]> {
    if (userIds.length === 0) return [];
    const rows = await rawRows<{ id: string; userId: string; sealed: string }>(
      this.tx,
      sql`select d.id, d.user_id as "userId", d.subscription_enc as sealed
        from push_device d where d.user_id = any(${uuids(userIds)}) and ${LISTENING}`,
    );
    return Promise.all(
      rows.map(async (r) => ({
        ...(JSON.parse(await this.crypto.open(r.sealed)) as PushTarget),
        id: r.id,
        userId: r.userId,
      })),
    );
  }

  async remove(userId: string, id: string): Promise<void> {
    await this.tx.execute(sql`delete from push_device where id = ${id} and user_id = ${userId}`);
  }

  /** What the push services answered: who was reached, who is gone, who said no. */
  async answered(a: {
    sent: readonly string[];
    gone: readonly string[];
    refused: readonly string[];
  }): Promise<void> {
    if (a.sent.length > 0)
      await this.tx.execute(
        sql`update push_device set last_used_at = now(), failures = 0 where id = any(${uuids(a.sent)})`,
      );
    if (a.refused.length > 0)
      await this.tx.execute(
        sql`update push_device set failures = failures + 1 where id = any(${uuids(a.refused)})`,
      );
    if (a.gone.length > 0 || a.refused.length > 0)
      await this.tx.execute(
        sql`delete from push_device where id = any(${uuids(a.gone)}) or (id = any(${uuids(a.refused)}) and failures >= ${REFUSALS})`,
      );
  }

  /** The installation's key pair; `make` is asked the first time anybody needs one. */
  async key(make: () => Promise<PushKey>): Promise<PushKey> {
    const kept = await this.keptKey();
    if (kept) return kept;
    const fresh = await make();
    await this.tx.execute(
      sql`insert into push_key (public_key, private_key_enc) values (${fresh.publicKey}, ${await this.crypto.seal(fresh.privateKey)}) on conflict (id) do nothing`,
    );
    // somebody else may have been first
    return (await this.keptKey()) ?? fresh;
  }

  private async keptKey(): Promise<PushKey | null> {
    const [r] = await rawRows<{ publicKey: string; sealed: string }>(
      this.tx,
      sql`select public_key as "publicKey", private_key_enc as sealed from push_key where id = 'vapid'`,
    );
    return r ? { publicKey: r.publicKey, privateKey: await this.crypto.open(r.sealed) } : null;
  }
}
