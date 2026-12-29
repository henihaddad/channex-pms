import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FakeClock, Id, IdentityService, type DomainEvent } from "@pms/core";
import { createTestDb } from "../testing/index.js";
import type { DbHandle } from "../client.js";
import { asSystem, withoutTenant, withTenant, type Tx } from "../tenant.js";
import { DrizzleAuditWriter } from "./audit.js";
import { DrizzleIdentityRepository } from "./identity.js";
import {
  claimEvent,
  drainOutbox,
  enqueueCoalesced,
  enqueueOutbox,
  pendingOutboxCount,
} from "./outbox.js";
import * as s from "../schema/index.js";

let handle: DbHandle;
const sha = (x: string) => createHash("sha256").update(x).digest("hex");
const ORG = Id.next();
const actor = { type: "user" as const, id: Id.next() };

beforeAll(async () => {
  handle = await createTestDb();
  await withoutTenant(handle.db, (tx) =>
    tx
      .insert(s.organization)
      .values({ id: ORG, name: "Org", slug: "org", country: "PT", defaultCurrency: "EUR" }),
  );
});
afterAll(() => handle.close());

describe("audit writer", () => {
  it("chains entries per org and verifies; a tampered row breaks verification", async () => {
    await withTenant(handle.db, { orgId: ORG, actor }, async (tx) => {
      const w = new DrizzleAuditWriter(tx, sha);
      for (let i = 0; i < 5; i++) {
        await w.append({
          orgId: ORG,
          actor,
          action: `test.${String(i)}`,
          subject: { kind: "x", id: String(i) },
          surface: "test",
          occurredAt: "2026-09-02T00:00:00Z",
        });
      }
      expect(await w.verify(ORG)).toEqual({ ok: true, checked: 5 });
    });
    // tamper as the owner role (bypassing pms_app's revoked privileges) — the trigger still fires
    await expect(
      handle.db.execute(`update audit_log set action = 'x' where seq = 3`),
    ).rejects.toThrow();
    // disable trigger to simulate a DBA edit, then verify detects it
    await handle.db.execute(`alter table audit_log disable trigger audit_log_no_update`);
    await handle.db.execute(`update audit_log set action = 'tampered' where seq = 3`);
    await handle.db.execute(`alter table audit_log enable trigger audit_log_no_update`);
    await withTenant(handle.db, { orgId: ORG, actor }, async (tx) => {
      expect(await new DrizzleAuditWriter(tx, sha).verify(ORG)).toMatchObject({
        ok: false,
        brokenAtSeq: 3,
      });
    });
  });

  it("an entry without anything to say, or with a day in it, reads back as it was written", async () => {
    const orgId = Id.next();
    await withoutTenant(handle.db, (tx) =>
      tx
        .insert(s.organization)
        .values({ id: orgId, name: "O3", slug: "o3", country: "PT", defaultCurrency: "EUR" }),
    );
    await withTenant(handle.db, { orgId, actor }, async (tx) => {
      const w = new DrizzleAuditWriter(tx, sha);
      const about = { orgId, actor, subject: { kind: "guest", id: "search" }, surface: "test" };
      const said = [
        { before: null, after: null },
        { after: { on: new Date(0), nobody: null, left: undefined, list: [undefined, 1] } },
        { before: 0, after: "" },
      ];
      for (const [i, x] of said.entries())
        await w.append({ ...about, ...x, action: `x.${i}`, occurredAt: "2026-09-02T00:00:00Z" });
      expect(await w.verify(orgId)).toEqual({ ok: true, checked: 3 });
    });
  });

  it("concurrent appenders keep a valid chain", async () => {
    const org2 = Id.next();
    await withoutTenant(handle.db, (tx) =>
      tx
        .insert(s.organization)
        .values({ id: org2, name: "O2", slug: "o2", country: "PT", defaultCurrency: "EUR" }),
    );
    await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        withTenant(handle.db, { orgId: org2, actor }, (tx) =>
          new DrizzleAuditWriter(tx, sha).append({
            orgId: org2,
            actor,
            action: `c.${String(i)}`,
            subject: { kind: "x", id: "1" },
            surface: "test",
            occurredAt: "2026-09-02T00:00:00Z",
          }),
        ),
      ),
    );
    await withTenant(handle.db, { orgId: org2, actor }, async (tx) => {
      expect(await new DrizzleAuditWriter(tx, sha).verify(org2)).toEqual({ ok: true, checked: 8 });
    });
  });
});

describe("outbox", () => {
  it("publishes once, survives a crash between publish and mark, and consumers claim exactly once", async () => {
    const ev: Omit<DomainEvent, "id"> = {
      orgId: ORG,
      type: "test.happened",
      aggregate: { kind: "x", id: Id.next() },
      payload: { n: 1 },
      occurredAt: "2026-09-02T00:00:00Z",
      dedupeKey: "test:1",
    };
    await withTenant(handle.db, { orgId: ORG, actor }, async (tx) => {
      await enqueueOutbox(tx, ev);
      await enqueueOutbox(tx, ev); // duplicate dedupe key is a no-op
      expect(await pendingOutboxCount(tx, ORG)).toBe(1);
    });
    const delivered: DomainEvent[] = [];
    // first attempt: publisher "crashes" after delivering
    await expect(
      drainOutbox(handle.db, {
        publish: async (e) => {
          delivered.push(e);
          throw new Error("crash");
        },
      }),
    ).resolves.toBe(0);
    // second attempt delivers again (at-least-once), mark succeeds
    expect(
      await drainOutbox(handle.db, {
        publish: async (e) => {
          delivered.push(e);
        },
      }),
    ).toBe(1);
    expect(delivered).toHaveLength(2);
    expect(
      await drainOutbox(handle.db, {
        publish: async () => {
          throw new Error("should not be called");
        },
      }),
    ).toBe(0);
    // consumer idempotency turns at-least-once into exactly-once effect
    const first = await asSystem(handle.db, ORG, (tx) =>
      claimEvent(tx, ORG, "availability", "test:1"),
    );
    const second = await asSystem(handle.db, ORG, (tx) =>
      claimEvent(tx, ORG, "availability", "test:1"),
    );
    expect([first, second]).toEqual([true, false]);
  });

  it("gives one organization's events to whoever asks for those alone", async () => {
    const other = Id.next();
    await withoutTenant(handle.db, (tx) =>
      tx
        .insert(s.organization)
        .values({ id: other, name: "O4", slug: "o4", country: "PT", defaultCurrency: "EUR" }),
    );
    for (const orgId of [ORG, other])
      await withTenant(handle.db, { orgId, actor }, (tx) =>
        enqueueOutbox(tx, {
          ...{ orgId, type: "test.happened", aggregate: { kind: "x", id: Id.next() } },
          ...{ payload: {}, occurredAt: "2026-09-02T00:00:00Z", dedupeKey: `alone:${orgId}` },
        }),
      );
    const got: string[] = [];
    const publisher = { publish: async (e: DomainEvent) => void got.push(e.orgId) };
    await drainOutbox(handle.db, publisher, 100, other);
    expect(got).toEqual([other]);
    await drainOutbox(handle.db, publisher);
    expect(got).toEqual([other, ORG]);
  });

  describe("asking to look at something again", () => {
    const place = Id.next();
    const look = (tx: Tx, id: Id = place, type = "ari.changed") =>
      enqueueCoalesced(tx, {
        orgId: ORG,
        type,
        aggregate: { kind: "property", id },
        payload: {},
        occurredAt: "2026-09-02T00:00:00Z",
      });
    const act = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> =>
      withTenant(handle.db, { orgId: ORG, actor }, fn);
    const waiting = () => act((tx) => pendingOutboxCount(tx, ORG));
    const publish = async (): Promise<string[]> => {
      const got: string[] = [];
      await drainOutbox(handle.db, { publish: async (e) => void got.push(e.type) });
      return got;
    };

    it("shares the asking that still waits, and never one that has left", async () => {
      await act(async (tx) => {
        await look(tx);
        await look(tx);
      });
      await act((tx) => look(tx));
      expect(await waiting()).toBe(1);
      // another place and another kind of look are askings of their own
      await act((tx) => look(tx, Id.next()));
      await act((tx) => look(tx, place, "booking.pull"));
      expect(await publish()).toEqual(["ari.changed", "ari.changed", "booking.pull"]);
      // a change made right after the event has left: whoever took it may have read already
      await act((tx) => look(tx));
      expect(await publish()).toEqual(["ari.changed"]);
      expect(await publish()).toEqual([]);
    });

    // two transactions at once need a server; the in-process database has one connection
    it.skipIf(!process.env.TEST_DATABASE_URL && !process.env.DATABASE_URL)(
      "does not leave before the change that shares it can be seen",
      async () => {
        await act((tx) => look(tx));
        let commit = (): void => undefined;
        const held = new Promise<void>((resolve) => (commit = resolve));
        let asked = (): void => undefined;
        const shares = new Promise<void>((resolve) => (asked = resolve));
        const change = act(async (tx) => {
          await look(tx);
          asked();
          await held;
        });
        await shares;
        expect(await publish()).toEqual([]);
        // a third change does not wait for the second: it asks for itself
        await act((tx) => look(tx));
        expect(await publish()).toEqual(["ari.changed"]);
        commit();
        await change;
        expect(await publish()).toEqual(["ari.changed"]);
      },
    );
  });
});

describe("identity repository", () => {
  it("runs sign-up, invitation and acceptance end to end against the database", async () => {
    const clock = new FakeClock("2026-09-02T10:00:00Z");
    const hasher = {
      hash: async (p: string) => `h:${p}`,
      verify: async (h: string, p: string) => h === `h:${p}`,
    };
    const totp = { generateSecret: () => "S", uri: () => "otpauth://x", verify: () => true };
    const crypto = {
      randomToken: () => Id.next() + Id.next(),
      sha256Hex: sha,
      fingerprint: (x: string) => `f:${x}`,
      seal: async (p: string) => p,
      open: async (p: string) => p,
    };
    const mailer = { send: async () => {} };
    const orgId = Id.next();
    const svcFor = (tx: ConstructorParameters<typeof DrizzleIdentityRepository>[0]) =>
      new IdentityService({
        repo: new DrizzleIdentityRepository(tx),
        hasher,
        totp,
        crypto,
        mailer,
        clock,
      });

    const signup = await withTenant(
      handle.db,
      { orgId, actor: { type: "user", id: "signup" } },
      (tx) =>
        svcFor(tx).signUp({
          orgId,
          email: "ana@example.com",
          password: "correct horse battery",
          name: "Ana",
          organization: { name: "Coastal", slug: "coastal", country: "PT", defaultCurrency: "EUR" },
          deviceFingerprint: "d1",
        }),
    );
    if (!signup.ok) throw new Error(signup.error.message);
    const ana = signup.value.user;

    const login = await withoutTenant(handle.db, (tx) =>
      svcFor(tx).login("ana@example.com", "correct horse battery", "d1"),
    );
    expect(login.ok && login.value.kind).toBe("session");

    const invite = await withTenant(
      handle.db,
      { orgId, actor: { type: "user", id: ana.id } },
      (tx) =>
        svcFor(tx).invite({
          orgId,
          email: "bob@example.com",
          invitedBy: ana.id,
          letter: { locale: "en", orgName: "Coastal", zone: "Europe/Lisbon" },
          grant: {
            roleKey: "property_manager",
            customRoleId: null,
            scopeType: "organization",
            scopeId: orgId,
            overrides: null,
            expiresAt: null,
          },
        }),
    );
    if (!invite.ok) throw new Error(invite.error.message);

    const accept = await withTenant(
      handle.db,
      { orgId, actor: { type: "user", id: "invitee" } },
      (tx) =>
        svcFor(tx).acceptInvitation(invite.value.token, {
          name: "Bob",
          password: "another strong password",
          deviceFingerprint: "d2",
        }),
    );
    if (!accept.ok || accept.value.entry.kind !== "session") throw new Error("not signed in");
    const { tokens } = accept.value.entry;

    const grants = await withTenant(
      handle.db,
      { orgId, actor: { type: "user", id: ana.id } },
      (tx) => new DrizzleIdentityRepository(tx).listGrantsForSubject("user", accept.value.user.id),
    );
    expect(grants).toHaveLength(1);
    expect(grants[0]).toMatchObject({ roleKey: "property_manager", scopeType: "organization" });

    // Bob's grant is invisible from another tenant
    const other = Id.next();
    await withoutTenant(handle.db, (tx) =>
      tx
        .insert(s.organization)
        .values({ id: other, name: "Other", slug: "other", country: "TN", defaultCurrency: "TND" }),
    );
    const foreign = await withTenant(handle.db, { orgId: other, actor }, (tx) =>
      new DrizzleIdentityRepository(tx).listGrantsForSubject("user", accept.value.user.id),
    );
    expect(foreign).toEqual([]);

    // refresh rotation works through the real session table
    const r = await withoutTenant(handle.db, (tx) => svcFor(tx).refresh(tokens.refreshToken, "d2"));
    expect(r.ok && typeof r.value.refreshToken).toBe("string");
    // the token just replaced still works for a moment (another tab), without rotating again
    const reuse = await withoutTenant(handle.db, (tx) =>
      svcFor(tx).refresh(tokens.refreshToken, "d2"),
    );
    expect(reuse.ok && reuse.value.refreshToken).toBe(null);
    const elsewhere = await withoutTenant(handle.db, (tx) =>
      svcFor(tx).refresh(tokens.refreshToken, "d3"),
    );
    expect(elsewhere.ok).toBe(false);

    // the invitations nobody accepted: renewed, withdrawn, and never those of somebody else
    const as = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> =>
      withTenant(handle.db, { orgId, actor: { type: "user", id: ana.id } }, fn);
    const ask = (email: string) =>
      as((tx) =>
        svcFor(tx).invite({
          orgId,
          email,
          invitedBy: ana.id,
          letter: { locale: "en", orgName: "Coastal", zone: "Europe/Lisbon" },
          grant: {
            roleKey: "cleaner",
            customRoleId: null,
            scopeType: "organization",
            scopeId: orgId,
            overrides: null,
            expiresAt: null,
          },
        }),
      );
    const open = () => as((tx) => new DrizzleIdentityRepository(tx).openInvitations(orgId));
    await ask("ines@example.com");
    await ask("rui@example.com");
    expect((await open()).map((i) => i.email)).toEqual(["rui@example.com", "ines@example.com"]);
    const [rui, ines] = await open();
    const { token } = await as((tx) =>
      svcFor(tx).inviteAgain(rui!, ana.id, {
        locale: "en",
        orgName: "Coastal",
        zone: "Europe/Lisbon",
      }),
    );
    await as((tx) => new DrizzleIdentityRepository(tx).withdrawInvitation(ines!.id));
    await as((tx) =>
      new DrizzleIdentityRepository(tx).withdrawInvitation(invite.value.invitation.id),
    );
    expect((await open()).map((i) => [i.email, i.tokenHash === rui!.tokenHash])).toEqual([
      ["rui@example.com", false],
    ]);
    expect((await as((tx) => svcFor(tx).invitationFor(token)))?.invitation.id).toBe(rui!.id);

    // somebody belongs where they have access today, the team they joined last first
    const bob = accept.value.user.id;
    const teams = () =>
      withoutTenant(handle.db, (tx) => new DrizzleIdentityRepository(tx).listMemberships(bob));
    expect((await teams()).map((m) => m.name)).toEqual(["Coastal"]);
    const access = { roleKey: "viewer", customRoleId: null, overrides: null, expiresAt: null };
    const there = Id.next();
    await withoutTenant(handle.db, (tx) =>
      new DrizzleIdentityRepository(tx).createGrant({
        id: there,
        orgId: other,
        subjectType: "user",
        subjectId: bob,
        scopeType: "organization",
        scopeId: other,
        createdBy: null,
        ...access,
      }),
    );
    expect((await teams()).map((m) => m.name)).toEqual(["Other", "Coastal"]);
    await as((tx) => svcFor(tx).revokeGrant(grants[0]!, ana.id));
    expect((await teams()).map((m) => m.name)).toEqual(["Other"]);
  });
});
