import { sql } from "drizzle-orm";
import { Id, type Crypto, type PushKey, type PushTarget } from "@pms/core";
import { isoAt, rawRows, uuids, type Tx } from "../tenant.js";

/** A browser or phone of somebody's, as their settings list it. */
export interface DeviceRow {
  id: string;
  name: string;
  sessionId: string;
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
    sessionId: string;
    target: PushTarget;
    name: string;
  }): Promise<string> {
    const sealed = await this.crypto.seal(JSON.stringify(d.target));
    // a browser has one address: an older one of the same session is not listened to any more
    const hash = this.crypto.sha256Hex(d.target.endpoint);
    await this.tx.execute(
      sql`delete from push_device where session_id = ${d.sessionId} and endpoint_hash <> ${hash}`,
    );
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

  /** The devices this person still is signed in on. */
  async of(userId: string): Promise<DeviceRow[]> {
    return rawRows(
      this.tx,
      sql`select d.id, d.name, d.session_id as "sessionId", ${isoAt(sql`d.created_at`)} as "createdAt", ${isoAt(sql`d.last_used_at`)} as "lastUsedAt"
        from push_device d join session s on s.id = d.session_id
        where d.user_id = ${userId} and s.revoked_at is null and s.expires_at > now() order by d.created_at`,
    );
  }

  async targets(userIds: readonly string[]): Promise<DeviceTarget[]> {
    if (userIds.length === 0) return [];
    const rows = await rawRows<{ id: string; userId: string; sealed: string }>(
      this.tx,
      sql`select d.id, d.user_id as "userId", d.subscription_enc as sealed
        from push_device d join session s on s.id = d.session_id
        where d.user_id = any(${uuids(userIds)}) and s.revoked_at is null and s.expires_at > now()`,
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
