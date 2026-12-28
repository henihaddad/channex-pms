import { sql } from "drizzle-orm";
import type {
  AssistantAddress,
  AssistantFailure,
  AssistantSettings,
  Crypto,
  Known,
} from "@pms/core";
import * as s from "../schema/index.js";
import { rawRows, type Tx } from "../tenant.js";
import { DrizzleAccessRepository } from "./access.js";

/** The model an organization connected, without its key (spec 09 §9.3a). */
export interface AssistantConnection extends AssistantAddress, AssistantSettings {
  /** The last characters of the key, to recognise it; null without one. */
  keyHint: string | null;
  acceptedBy: string | null;
  acceptedAt: string;
  lastOkAt: string | null;
  /** Only while it is the latest thing that happened. */
  lastError: AssistantFailure | null;
  lastErrorAt: string | null;
}

export class DrizzleAssistantRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
    private readonly crypto: Crypto,
  ) {}

  async get(): Promise<AssistantConnection | null> {
    const [r] = await rawRows<AssistantConnection>(
      this.tx,
      sql`select a.provider, a.base_url as "baseUrl", a.model, a.model_name as "modelName", a.features, a.tone, a.instructions,
            a.key_hint as "keyHint", u.name as "acceptedBy", a.accepted_at::text as "acceptedAt", a.last_ok_at::text as "lastOkAt",
            case when a.last_ok_at is null or a.last_error_at > a.last_ok_at then a.last_error end as "lastError",
            a.last_error_at::text as "lastErrorAt"
          from assistant_connection a left join "user" u on u.id = a.accepted_by where a.org_id = ${this.orgId}`,
    );
    return r ?? null;
  }

  /** The key itself, for the one request that needs it. Never sent to a browser. */
  async key(): Promise<string | null> {
    const [r] = await rawRows<{ k: string | null }>(
      this.tx,
      sql`select key_enc as k from assistant_connection where org_id = ${this.orgId}`,
    );
    return r?.k ? this.crypto.open(r.k) : null;
  }

  /**
   * What the booking and the house know that must not reach a model and that no pattern would spot:
   * the names of the people staying, door codes, Wi-Fi passwords.
   */
  async known(propertyId: string, bookingId: string | null): Promise<Known> {
    const people = await rawRows<{
      names: Array<{ name?: string; surname?: string }> | null;
      name_enc: string | null;
      surname_enc: string | null;
    }>(
      this.tx,
      sql`select br.guest_names as names, g.name_enc, g.surname_enc from booking b
          left join guest g on g.id = b.guest_id left join booking_room br on br.booking_id = b.id where b.id = ${bookingId}`,
    );
    const names: string[] = [];
    for (const p of people) {
      const [first, last] = [
        p.name_enc ? await this.crypto.open(p.name_enc) : "",
        p.surname_enc ? await this.crypto.open(p.surname_enc) : "",
      ];
      names.push(`${first} ${last}`.trim());
      for (const n of p.names ?? []) names.push(`${n.name ?? ""} ${n.surname ?? ""}`.trim());
    }
    const secrets: string[] = [];
    const codes = await rawRows<{ value_enc: string }>(
      this.tx,
      sql`select value_enc from access_credential where booking_id = ${bookingId} and value_enc is not null`,
    );
    for (const c of codes) secrets.push(await this.crypto.open(c.value_enc));
    const kept = await rawRows<{ v: string | null }>(
      this.tx,
      sql`select u.attributes ->> 'wifi_password' as v from unit u where u.property_id = ${propertyId}
          union select x.section -> 'fields' ->> 'password' from property_guide g, jsonb_array_elements(g.sections) as x(section) where g.property_id = ${propertyId}`,
    );
    for (const k of kept) if (k.v) secrets.push(k.v);
    const ways = new DrizzleAccessRepository(this.tx, this.orgId, this.crypto);
    for (const w of await ways.openWays(propertyId)) if (w.code) secrets.push(w.code);
    // whatever else opens or stops something there: the alarm, the box, the gate
    for (const w of await ways.ways([propertyId]))
      for (const note of [w.staffNote, ...Object.values(w.notes)])
        secrets.push(...(note?.match(/\d{4,}/g) ?? []));
    return { names: [...new Set(names)].filter(Boolean), secrets: [...new Set(secrets)] };
  }

  async connect(
    c: AssistantAddress & AssistantSettings & { key: string | null },
    by: string,
    nowIso: string,
  ): Promise<void> {
    const row = {
      provider: c.provider,
      baseUrl: c.baseUrl,
      model: c.model,
      modelName: c.modelName,
      keyEnc: c.key ? await this.crypto.seal(c.key) : null,
      keyHint: c.key && c.key.length > 12 ? c.key.slice(-4) : null,
      features: c.features,
      tone: c.tone,
      instructions: c.instructions,
      acceptedBy: by,
      acceptedAt: nowIso,
      lastOkAt: null,
      lastError: null,
      lastErrorAt: null,
      updatedAt: nowIso,
    };
    await this.tx
      .insert(s.assistantConnection)
      .values({ orgId: this.orgId, ...row })
      .onConflictDoUpdate({ target: s.assistantConnection.orgId, set: row });
  }

  async settings(c: AssistantSettings, nowIso: string): Promise<void> {
    await this.tx
      .update(s.assistantConnection)
      .set({ ...c, updatedAt: nowIso })
      .where(sql`${s.assistantConnection.orgId} = ${this.orgId}`);
  }

  async disconnect(): Promise<void> {
    await this.tx
      .delete(s.assistantConnection)
      .where(sql`${s.assistantConnection.orgId} = ${this.orgId}`);
  }

  /** How the last request went: the settings page says so before anybody wonders. */
  async note(why: AssistantFailure | null, nowIso: string): Promise<void> {
    await this.tx
      .update(s.assistantConnection)
      .set(why ? { lastError: why, lastErrorAt: nowIso } : { lastOkAt: nowIso })
      .where(sql`${s.assistantConnection.orgId} = ${this.orgId}`);
  }
}
