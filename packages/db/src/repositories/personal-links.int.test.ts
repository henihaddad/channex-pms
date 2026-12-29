import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { FakeClock, Id, IdentityService, type Crypto, type IdentityDeps } from "@pms/core";
import type { DbHandle } from "../client.js";
import * as s from "../schema/index.js";
import { withoutTenant, withTenant, type Tx } from "../tenant.js";
import { createTestDb } from "../testing/index.js";
import { accountExport } from "./account-export.js";
import { DrizzleIdentityRepository, personOfLink, sawLink } from "./identity.js";
import { DrizzleNoticeRepository } from "./notices.js";
import { DrizzlePushRepository } from "./push.js";
import { DrizzleTeamRepository } from "./team.js";

/**
 * Somebody who works with a link of their own (spec 02 RBAC-13), as it is kept: on the team without
 * an address, found by what the link carries and by nothing else, and out when it ends.
 */
let handle: DbHandle;
const ORG = Id.next();
const OTHER = Id.next();
const BOSS = Id.next();
const clock = new FakeClock("2026-09-01T12:00:00Z");
const crypto: Crypto = {
  randomToken: (bytes) => randomBytes(bytes ?? 32).toString("base64url"),
  sha256Hex: (x) => createHash("sha256").update(x).digest("hex"),
  fingerprint: (x) => `f:${x}`,
  seal: async (p) => `s:${p}`,
  open: async (p) => p.slice(2),
};
const inOrg = <T>(orgId: Id, fn: (tx: Tx) => Promise<T>) =>
  withTenant(handle.db, { orgId, actor: { type: "user", id: BOSS } }, fn);
const service = (tx: Tx) =>
  new IdentityService({
    repo: new DrizzleIdentityRepository(tx),
    crypto,
    clock,
    ...({} as Pick<IdentityDeps, "hasher" | "totp" | "mailer">),
  });
const whose = (token: string) =>
  withoutTenant(handle.db, (tx) => personOfLink(tx, crypto.sha256Hex(token)));

const add = async (over: { name?: string; phone?: string | null; email?: string | null } = {}) => {
  const added = await inOrg(ORG, (tx) =>
    service(tx).addByLink({
      ...{ orgId: ORG, name: "Maria", locale: "pt", roleKey: "cleaner", addedBy: BOSS },
      ...{ phone: "351912345678", email: null, ...over },
    }),
  );
  if (!added.ok) throw added.error;
  return { id: added.value.user.id, token: added.value.token };
};
/** Their phone, which came with the link, shows what comes in. */
const phone = (userId: string, name: string) =>
  inOrg(ORG, (tx) =>
    new DrizzlePushRepository(tx, crypto).add({
      ...{ userId, sessionId: null, name },
      target: { endpoint: `https://fcm.googleapis.com/fcm/send/${name}`, p256dh: "k", auth: "a" },
    }),
  );
const phones = (userId: string) =>
  inOrg(ORG, async (tx) =>
    (await new DrizzlePushRepository(tx, crypto).of(userId)).map((d) => d.name),
  );

beforeAll(async () => {
  handle = await createTestDb();
  await withoutTenant(handle.db, async (tx) => {
    for (const [id, slug] of [
      [ORG, "links-a"],
      [OTHER, "links-b"],
    ] as const)
      await tx
        .insert(s.organization)
        .values({ id, name: slug, slug, country: "PT", defaultCurrency: "EUR" });
    await tx.insert(s.user).values({ id: BOSS, email: "boss@example.com", name: "Ana" });
  });
});
afterAll(() => handle.close());

describe("a link of somebody's own", () => {
  it("is found by what it carries, and only its hash and a sealed copy are kept", async () => {
    const { id, token } = await add();
    expect(await whose(token)).toEqual({
      ...{ userId: id, orgId: ORG, orgName: "links-a" },
      ...{ name: "Maria", locale: "pt" },
    });
    expect(await whose(token.toLowerCase())).toBeNull();
    const [row] = await inOrg(ORG, (tx) => tx.select().from(s.personalLink));
    expect(row).toMatchObject({
      tokenHash: crypto.sha256Hex(token),
      tokenEnc: `s:${token}`,
      seenAt: null,
    });
    // two people nobody knows an address of are no clash, and no other company sees either
    await add({ name: "Rui", phone: null });
    expect(await inOrg(OTHER, (tx) => tx.select().from(s.personalLink))).toEqual([]);
    expect(
      await inOrg(OTHER, (tx) => new DrizzleIdentityRepository(tx).findPersonalLink(id)),
    ).toBeNull();
  });

  it("puts its person on the team, with the way to reach them and when they last came", async () => {
    const { id } = await add({ name: "Zoé", email: "Zoe@Example.com" });
    const me = async () =>
      (await inOrg(ORG, (tx) => new DrizzleTeamRepository(tx, ORG).members())).find(
        (m) => m.userId === id,
      );
    expect(await me()).toMatchObject({
      ...{ name: "Zoé", email: null, roleKey: "cleaner" },
      link: { language: "pt", phone: "351912345678", email: "zoe@example.com", seenAt: null },
    });
    const came = (at: string) => inOrg(ORG, (tx) => sawLink(tx, id, at));
    await came("2026-09-02T08:00:00.000Z");
    // twice within the hour is one visit: an open page asks every three minutes
    await came("2026-09-02T08:40:00.000Z");
    expect((await me())!.link!.seenAt).toBe("2026-09-02T08:00:00.000Z");
    await came("2026-09-02T09:30:00.000Z");
    expect((await me())!.link!.seenAt).toBe("2026-09-02T09:30:00.000Z");
    // whoever leaves with their data takes the address and the number along
    const { team } = await inOrg(ORG, (tx) => accountExport(tx, ORG, crypto));
    expect(team).toContainEqual(
      expect.objectContaining({ id, email: "zoe@example.com", phone: "351912345678" }),
    );
  });

  it("stays the same when the office corrects a name, a number or a language", async () => {
    const { id, token } = await add({ name: "Lucia" });
    await phone(id, "lucia-phone");
    const to = { name: "Lucía", locale: "es", phone: null, email: "Lucia@Example.com" };
    const done = await inOrg(ORG, (tx) => service(tx).changeByLink({ userId: id }, to));
    expect(done.ok).toBe(true);
    expect(await whose(token)).toMatchObject({ userId: id, name: "Lucía", locale: "es" });
    expect(await phones(id)).toEqual(["lucia-phone"]);
    const members = await inOrg(ORG, (tx) => new DrizzleTeamRepository(tx, ORG).members());
    expect(members.find((m) => m.userId === id)?.link).toEqual({
      ...{ language: "es", phone: null, email: "lucia@example.com", seenAt: null },
    });
    // the key itself is read from its sealed copy, by this company only
    const key = (orgId: Id) =>
      inOrg(orgId, async (tx) => {
        const link = await new DrizzleIdentityRepository(tx).findPersonalLink(id);
        return link && service(tx).keyOf(link);
      });
    expect([await key(ORG), await key(OTHER)]).toEqual([token, null]);
  });

  it("lets its phones show what comes in, until there is another link or none", async () => {
    const { id, token } = await add({ name: "Nuno" });
    await phone(id, "nuno-old");
    expect(await phones(id)).toEqual(["nuno-old"]);
    const knows = (name: string) =>
      inOrg(ORG, (tx) =>
        new DrizzlePushRepository(tx, crypto).knows({
          ...{ userId: id, sessionId: null },
          endpoint: `https://fcm.googleapis.com/fcm/send/${name}`,
        }),
      );
    expect([await knows("nuno-old"), await knows("nuno-new")]).toEqual([true, false]);

    // another link: what the old one opened is shut at once, the phone it was on included
    const next = await inOrg(ORG, (tx) => service(tx).renewLink({ userId: id }));
    expect(await whose(token)).toBeNull();
    expect(await whose(next.token)).toMatchObject({ userId: id });
    expect(await phones(id)).toEqual([]);
    await phone(id, "nuno-new");
    const people = () =>
      inOrg(ORG, (tx) => new DrizzleNoticeRepository(tx, ORG, crypto).people([id]));
    expect(await people()).toMatchObject([
      { linkSealed: `s:${next.token}`, email: null, devices: 1, locale: "pt" },
    ]);

    // off the team: the link opens nothing, and nothing reaches the phone
    await inOrg(ORG, async (tx) => {
      const repo = new DrizzleIdentityRepository(tx);
      const [grant] = await repo.listGrantsForSubject("user", id);
      expect((await service(tx).revokeGrant(grant!, BOSS)).ok).toBe(true);
    });
    expect(await whose(next.token)).toBeNull();
    expect(await phones(id)).toEqual([]);
    expect(await people()).toEqual([]);
  });
});
