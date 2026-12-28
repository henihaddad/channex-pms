import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { byCharacter, Id, type Crypto } from "@pms/core";
import type { DbHandle } from "../client.js";
import * as s from "../schema/index.js";
import { withoutTenant, withTenant } from "../tenant.js";
import { createTestDb } from "../testing/index.js";
import { DrizzleMessagingRepository } from "./messaging.js";

/** A message is all the texts of one name, one for each language (spec 09 §9.3). */
let handle: DbHandle;
const ORG = Id.next();
const actor = { type: "user" as const, id: Id.next() };
const crypto: Crypto = {
  randomToken: () => "token",
  sha256Hex: (x) => x,
  seal: (p) => Promise.resolve(`s:${p}`),
  open: (p) => Promise.resolve(p.slice(2)),
};
const run = <T>(fn: (repo: DrizzleMessagingRepository) => Promise<T>) =>
  withTenant(handle.db, { orgId: ORG, actor }, (tx) =>
    fn(new DrizzleMessagingRepository(tx, ORG, crypto)),
  );
const save = (name: string, locale: string, body = `${name} ${locale}`, id?: string) =>
  run((r) =>
    r.saveTemplate({
      ...(id ? { id } : {}),
      name,
      locale,
      body,
      category: "general",
      channelScope: null,
      warnings: [],
      createdBy: actor.id,
    }),
  );
const rule = (templateId: string) =>
  run(async (r) => {
    const id = await r.saveRule({
      name: "Rule",
      trigger: "booking_confirmed",
      offsetDays: null,
      atLocalTime: null,
      conditions: {},
      templateId,
      quietFrom: null,
      quietTo: null,
      createdBy: actor.id,
    });
    await r.setRuleEnabled(id, true);
    return id;
  });
const ruleNow = async (id: string) => (await run((r) => r.listRules())).find((r) => r.id === id)!;
const names = async () =>
  (await run((r) => r.listTemplates())).map((t) => `${t.name}/${t.locale}`).sort(byCharacter);

beforeAll(async () => {
  handle = await createTestDb();
  await withoutTenant(handle.db, (tx) =>
    tx.insert(s.organization).values({
      id: ORG,
      name: "Templates",
      slug: "templates",
      country: "PT",
      defaultCurrency: "EUR",
    }),
  );
});
beforeEach(() =>
  run(async (r) => {
    for (const t of await r.listTemplates()) await r.archiveTemplate(t.id);
  }),
);
afterAll(() => handle.close());

it("gives a new name to every language of a message, so that nobody's goes missing", async () => {
  const en = await save("Welcome", "en");
  await save("Welcome", "fr");
  await save("Goodbye", "en");
  await save("Hello", "en", "Hello there", en);
  expect(await names()).toEqual(["Goodbye/en", "Hello/en", "Hello/fr"]);
});

it("never has two texts of one message in one language", async () => {
  const en = await save("Welcome", "en");
  await expect(save("Welcome", "en", "Another")).rejects.toMatchObject({
    code: "template_exists",
    details: { id: en },
  });
  // the French one would become the second French one of the other message
  const de = await save("Hello", "de");
  await save("Hello", "fr");
  await save("Welcome", "fr");
  await expect(save("Welcome", "de", "Hallo", de)).rejects.toMatchObject({
    code: "template_exists",
  });
  expect(await names()).toEqual(["Hello/de", "Hello/fr", "Welcome/en", "Welcome/fr"]);
});

it("joins a language to a message by giving it the name of that message", async () => {
  await save("Welcome", "en");
  const de = await save("Willkommen", "de");
  await save("Welcome", "de", "Hallo", de);
  expect(await names()).toEqual(["Welcome/de", "Welcome/en"]);
});

it("lets an archived text's name be used again", async () => {
  const old = await save("Welcome", "en");
  await run((r) => r.archiveTemplate(old));
  const id = await save("Welcome", "en", "Better words");
  expect(id).not.toBe(old);
  await run((r) => r.archiveTemplate(id));
  await save("Welcome", "en", "Third time");
  expect(await names()).toEqual(["Welcome/en"]);
});

it("keeps a rule going in another language when its text is archived, and stops it with the last", async () => {
  const fr = await save("Welcome", "fr");
  const en = await save("Welcome", "en");
  const id = await rule(fr);
  await run((r) => r.archiveTemplate(fr));
  expect(await ruleNow(id)).toMatchObject({ templateId: en, enabled: true });
  await run((r) => r.archiveTemplate(en));
  expect(await ruleNow(id)).toMatchObject({ enabled: false });
});
