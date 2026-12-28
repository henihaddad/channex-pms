import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { byCharacter, Id, type DomainEvent, type Mailer } from "@pms/core";
import {
  DrizzleCleaningRepository,
  DrizzleMaintenanceRepository,
  DrizzleOperationsRepository,
  eraseOldCleanPhotos,
  schema,
  sql,
  withoutTenant,
} from "@pms/db";
import {
  acceptCleans,
  addCleanPhoto,
  cleanerAt,
  cleanerPage,
  cleanerUrl,
  declineClean,
  giveClean,
  planCleans,
  reportFromClean,
  setHomeCleaning,
  stepClean,
  tellOfTomorrow,
  tickClean,
} from "./cleaning.js";
import { openTestHouse, type TestHouse } from "./house.fixtures.js";
import { deliverNotice } from "./notifications.js";

/**
 * Cleaners who have a link and no account (spec 08 §8.7a): the jobs they get by themselves, what
 * their page shows and when, and what happens when they cannot come.
 */
let h: TestHouse;
const mails: Parameters<Mailer["send"]>[0][] = [];
const mailer: Mailer = { send: async (m) => void mails.push(m) };

const cleaning = <T>(fn: (r: DrizzleCleaningRepository) => Promise<T>) =>
  h.run((tx) => fn(new DrizzleCleaningRepository(tx, h.ORG, h.crypto)));
const hire = (name: string, language = "pt", email: string | null = `${name}@example.com`) =>
  cleaning((r) => r.create({ name, email, phone: null, language, createdBy: null }));
const page = async (who: string) => (await h.run((tx) => cleanerPage(h.deps(), tx, h.ORG, who)))!;
const theirs = (who: string, access: string | null = null) =>
  h.run((tx) =>
    setHomeCleaning(h.deps(), tx, h.ORG, {
      propertyId: h.at.propertyId,
      assigneeId: who,
      access,
      by: h.MANAGER,
    }),
  );
const cleans = () =>
  h.query<{ id: string; date: string; who: string | null; state: string }>(
    sql`select id, date::text, assignee_id as who, state from turnover_task
        where property_id = ${h.at.propertyId} and state <> 'cancelled' order by date`,
  );
/** The worker, and then the post: every notice of the events goes out. */
const post = async (events?: DomainEvent[]) => {
  mails.length = 0;
  const deps = { ...h.deps(), db: h.handle.db, log: h.log, mailer };
  for (const e of events ?? (await h.work()))
    if (e.type.startsWith("notify.")) await deliverNotice(deps, e);
  return mails.map((m) => [m.to, m.template, m.params.kind]);
};
/** Two pictures that differ, as far as anybody here looks at them. */
const jpeg = (n: number) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, n]);

beforeAll(async () => {
  h = await openTestHouse("cleaning");
  await withoutTenant(h.handle.db, async (tx) => {
    await tx.insert(schema.orgMembership).values({ userId: h.MANAGER, orgId: h.ORG });
    await tx.insert(schema.grant).values({
      id: Id.next(),
      orgId: h.ORG,
      subjectType: "user",
      subjectId: h.MANAGER,
      roleKey: "org_owner",
      scopeType: "organization",
      scopeId: h.ORG,
      createdBy: h.MANAGER,
    });
  });
});
beforeEach(async () => {
  h.clock.set("2026-10-01T09:00:00Z");
  await h.newListing({ address: { street: "Rua Garrett 12", city: "Lisboa", country: "PT" } });
  await h.work();
});
afterAll(() => h.close());

describe("an order for the day (OPS-2)", () => {
  const onTheMap = (lat: string, lng: string) =>
    h.run((tx) =>
      tx.execute(
        sql`insert into booking_engine_settings (property_id, org_id, lat, lng) values (${h.at.propertyId}, ${h.ORG}, ${lat}, ${lng})`,
      ),
    );
  const plan = (date: string) =>
    h.run((tx) => planCleans(h.deps(), tx, h.ORG, { date, by: h.MANAGER }));
  const day = (date: string) =>
    h.query<{ home: string; who: string | null; stop: number | null; way: number | null }>(
      sql`select property_id as home, assignee_id as who, sequence as stop, travel_minutes_estimate as way
          from turnover_task where date = ${date} and state <> 'cancelled' order by assignee_id, sequence`,
    );

  it("gives what is nobody's to whoever is near, and takes nothing away from anybody", async () => {
    const paris = await h.newListing({ timezone: "Europe/Paris" });
    h.use(paris);
    await onTheMap("48.8500", "2.3500");
    const nearParis = await hire("Anne", "fr");
    await theirs(nearParis);
    await h.direct("2026-10-09", "2026-10-12");
    // two streets further on, nobody's yet
    const nextStreet = await h.newListing({ timezone: "Europe/Paris" });
    h.use(nextStreet);
    await onTheMap("48.8520", "2.3500");
    await h.direct("2026-10-09", "2026-10-12");
    // and one in Lisbon, with somebody there who has no clean today
    const lisbon = await h.newListing();
    h.use(lisbon);
    await onTheMap("38.7120", "-9.1290");
    const nearLisbon = await hire("Marta", "pt");
    await theirs(nearLisbon);
    await h.work();

    expect(await plan("2026-10-12")).toBe(true);
    const rows = await day("2026-10-12");
    expect(rows).toEqual([
      { home: expect.any(String), who: nearParis, stop: 1, way: 5 },
      { home: expect.any(String), who: nearParis, stop: 2, way: 6 },
    ]);
    expect(new Set(rows.map((r) => r.home))).toEqual(
      new Set([paris.propertyId, nextStreet.propertyId]),
    );
    // the same again changes nothing
    await plan("2026-10-12");
    expect(await day("2026-10-12")).toEqual(rows);
    // and whoever does them finds them in that order, whichever way round it is
    const theirDay = async () =>
      (
        await h.run((tx) =>
          new DrizzleOperationsRepository(tx, h.ORG).tasksOn("2026-10-12", {
            assigneeId: nearParis,
          }),
        )
      ).map((t) => t.propertyId);
    const inOrder = rows.map((r) => r.home);
    expect(await theirDay()).toEqual(inOrder);
    await h.run((tx) =>
      tx.execute(sql`update turnover_task set sequence = 3 - sequence where date = '2026-10-12'`),
    );
    expect(await theirDay()).toEqual([...inOrder].reverse());
  });
});

describe("a cleaner without an account", () => {
  it("gets the cleans of their homes by themselves, and hears about the ones that are near", async () => {
    await h.direct("2026-10-03", "2026-10-05");
    const rosa = await hire("rosa");
    expect(await theirs(rosa)).toBe(1);
    // what was already in the book is on the page; only today's and tomorrow's are worth a mail
    expect(await post()).toEqual([]);
    expect(await cleans()).toMatchObject([{ date: "2026-10-05", who: rosa, state: "assigned" }]);

    // a new booking brings its clean straight to them, and a mail with their own link
    await h.direct("2026-10-08", "2026-10-10");
    const [notice] = await h.query<{ payload: object }>(
      sql`select payload from outbox_event where type = 'notify.task_new' and payload->>'to' = ${rosa}`,
    );
    expect(notice!.payload).toMatchObject({
      params: { date: "2026-10-10", from: "11:00", address: "Rua Garrett 12, Lisboa" },
    });
    // one that is far away waits on the page
    await h.direct("2026-11-10", "2026-11-12");
    expect((await cleans()).map((c) => [c.date, c.who])).toEqual([
      ["2026-10-05", rosa],
      ["2026-10-10", rosa],
      ["2026-11-12", rosa],
    ]);
    expect(
      await h.query(
        sql`select 1 from outbox_event where type = 'notify.task_new' and payload->>'to' = ${rosa}`,
      ),
    ).toHaveLength(1);
  });

  it("is written to in their language with a link that needs no password", async () => {
    const rosa = await hire("rosa2", "pt");
    await h.direct("2026-10-03", "2026-10-05");
    const [clean] = await cleans();
    await h.run((tx) =>
      giveClean(h.deps(), tx, h.ORG, { taskId: clean!.id, assigneeId: rosa, by: h.MANAGER }),
    );
    expect(await post()).toEqual([["rosa2@example.com", "cleaner_notice", "task_new"]]);
    const url = await h.run((tx) => cleanerUrl(h.deps(), tx, h.ORG, rosa));
    expect(mails[0]).toMatchObject({ locale: "pt", params: { host: "O", url } });
    expect(await cleanerAt({ ...h.deps(), db: h.handle.db }, url!.split("/clean/")[1]!)).toEqual({
      orgId: h.ORG,
      id: rosa,
    });

    // pressing the same name again changes nothing and writes to nobody
    await h.run((tx) =>
      stepClean(h.deps(), tx, h.ORG, rosa, { taskId: clean!.id, to: "accepted" }),
    );
    await h.run((tx) =>
      giveClean(h.deps(), tx, h.ORG, { taskId: clean!.id, assigneeId: rosa, by: h.MANAGER }),
    );
    expect(await post()).toEqual([]);
    expect((await cleans())[0]!.state).toBe("accepted");

    // somebody else does it: both hear, the one who decided does not
    const ivo = await hire("ivo", "en");
    await h.run((tx) =>
      giveClean(h.deps(), tx, h.ORG, { taskId: clean!.id, assigneeId: ivo, by: h.MANAGER }),
    );
    expect((await post()).sort(([a = ""], [b = ""]) => byCharacter(a, b))).toEqual([
      ["ivo@example.com", "cleaner_notice", "task_new"],
      ["rosa2@example.com", "cleaner_notice", "task_given_away"],
    ]);
    await h.run((tx) =>
      giveClean(h.deps(), tx, h.ORG, { taskId: clean!.id, assigneeId: h.MANAGER, by: h.MANAGER }),
    );
    expect(await post()).toEqual([["ivo@example.com", "cleaner_notice", "task_given_away"]]);
  });

  it("says yes to all that was on the page, and to nothing that came since", async () => {
    const rosa = await hire("rosa9");
    await h.direct("2026-10-03", "2026-10-05");
    await h.direct("2026-10-07", "2026-10-09");
    await theirs(rosa);
    const seen = (await page(rosa)).jobs.map((j) => j.id);
    // the phone has no signal: one clean goes to somebody else, and a new one comes
    const ivo = await hire("ivo2", "en");
    await h.run((tx) =>
      giveClean(h.deps(), tx, h.ORG, { taskId: seen[1]!, assigneeId: ivo, by: h.MANAGER }),
    );
    await h.direct("2026-10-12", "2026-10-14");
    const yes = (ids: readonly string[]) =>
      h.run((tx) => acceptCleans(h.deps(), tx, h.ORG, rosa, ids));
    expect(await yes(seen)).toBe(false);
    expect(await cleans()).toMatchObject([
      { date: "2026-10-05", who: rosa, state: "accepted" },
      { date: "2026-10-09", who: ivo, state: "assigned" },
      { date: "2026-10-14", who: rosa, state: "assigned" },
    ]);
    // sent a second time, it takes nothing back from what was begun in the meantime
    await h.run((tx) => stepClean(h.deps(), tx, h.ORG, rosa, { taskId: seen[0]!, to: "on_site" }));
    expect(await yes(seen.slice(0, 1))).toBe(true);
    expect((await cleans())[0]!.state).toBe("on_site");
  });

  it("sees how many people come and when, and how to get in only from the day before", async () => {
    const rosa = await hire("rosa3");
    await h.direct("2026-10-03", "2026-10-05");
    await h.direct("2026-10-05", "2026-10-07", { adults: 3, children: 1 });
    await theirs(rosa, "Key box 4711, behind the green door");
    const [first, second] = (await page(rosa)).jobs;
    expect(first).toMatchObject({
      date: "2026-10-05",
      type: "changeover",
      windowFrom: "11:00",
      windowTo: "14:30",
      address: "Rua Garrett 12, Lisboa",
      arrival: { date: "2026-10-05", time: "15:00", guests: 4 },
      access: { state: "later" },
      canDecline: true,
    });
    // nobody comes after the second stay, and nobody waits for it
    expect(second).toMatchObject({ date: "2026-10-07", windowTo: null, arrival: null });
    expect(JSON.stringify(await page(rosa))).not.toMatch(/Marta|Reis|4711/);

    h.clock.set("2026-10-04T07:00:00Z");
    expect((await page(rosa)).jobs[0]!.access).toEqual({
      state: "open",
      text: "Key box 4711, behind the green door",
    });
    h.clock.set("2026-10-05T12:00:00Z");
    await h.run((tx) => stepClean(h.deps(), tx, h.ORG, rosa, { taskId: first!.id, to: "done" }));
    expect((await page(rosa)).jobs[0]).toMatchObject({ state: "done", access: null });
  });

  it("finishes with the list ticked and the photos taken, and the home is clean", async () => {
    await h.run((tx) =>
      new DrizzleOperationsRepository(tx, h.ORG).insertChecklist({
        id: Id.next(),
        name: "Leaving",
        taskType: "departure",
        items: [
          { key: "beds", label: "Beds made", requiresPhoto: false },
          { key: "kitchen", label: "Kitchen", requiresPhoto: true },
        ],
      }),
    );
    const rosa = await hire("rosa4");
    await h.direct("2026-10-03", "2026-10-05");
    await theirs(rosa);
    h.clock.set("2026-10-05T10:00:00Z");
    const [clean] = await cleans();
    const taskId = clean!.id;
    const step = (to: "accepted" | "on_site" | "done", done?: string[]) =>
      h.run((tx) => stepClean(h.deps(), tx, h.ORG, rosa, { taskId, to, done }));
    await h.run((tx) =>
      tx.execute(sql`update unit set status = 'dirty' where id = ${h.at.unitId}`),
    );

    expect(await step("on_site")).toEqual({ ok: true, state: "on_site" });
    // what is ticked is kept although the list is not complete
    expect(await step("done", ["beds"])).toEqual({
      ok: false,
      code: "checklist",
      left: ["Kitchen"],
    });
    expect((await page(rosa)).jobs[0]!.checklist.map((c) => c.done)).toEqual([true, false]);
    // what is running out stands with the clean, until somebody says otherwise
    const tick = (needed?: string[]) =>
      h.run((tx) => tickClean(h.deps(), tx, h.ORG, rosa, { taskId, done: ["beds"], needed }));
    await tick(["Papel higiénico", " "]);
    await tick();
    expect((await page(rosa)).jobs[0]!.needed).toEqual(["Papel higiénico"]);
    await tick([]);
    expect((await page(rosa)).jobs[0]!.needed).toEqual([]);

    const shoot = (n: number, itemKey: string | null = "kitchen") =>
      h.run((tx) => addCleanPhoto(h.deps(), tx, h.ORG, { taskId, itemKey, bytes: jpeg(n) }));
    const one = await shoot(1);
    // the phone lost its connection and sent it again
    expect(await shoot(1)).toEqual(one);
    expect((await page(rosa)).jobs[0]!.checklist[1]).toMatchObject({
      done: true,
      photos: [one.ok && one.id],
    });
    const html = new TextEncoder().encode("<svg onload=alert(1)>");
    expect(
      await h.run((tx) =>
        addCleanPhoto(h.deps(), tx, h.ORG, { taskId, itemKey: null, bytes: html }),
      ),
    ).toEqual({ ok: false, code: "not_a_photo" });
    // one picture of an open room proves two things, and shows a problem as well
    const beds = await shoot(1, "beds");
    const tap = await shoot(1, null);
    const photos = tap.ok ? [tap.id] : [];
    await h.run((tx) =>
      reportFromClean(
        h.deps(),
        tx,
        h.ORG,
        { id: rosa, name: "Rosa" },
        { taskId, what: "The tap drips", photos },
      ),
    );
    expect((await page(rosa)).jobs[0]).toMatchObject({
      photos: [],
      problems: ["The tap drips"],
      checklist: [{ photos: [beds.ok && beds.id] }, { done: true, photos: [one.ok && one.id] }],
    });

    expect(await step("done", ["beds"])).toEqual({ ok: true, state: "done" });
    expect(await step("done", ["beds"])).toEqual({ ok: true, state: "done" });
    expect(await h.query(sql`select status from unit where id = ${h.at.unitId}`)).toEqual([
      { status: "clean" },
    ]);
    const task = await h.run((tx) => new DrizzleOperationsRepository(tx, h.ORG).task(taskId));
    expect(task).toMatchObject({ assigneeName: "rosa4", byLink: true, photoCount: 3 });
    // pressed by mistake: back to work, with everything still ticked
    expect(await step("on_site")).toEqual({ ok: true, state: "on_site" });
    expect((await page(rosa)).jobs[0]!.checklist.map((c) => c.done)).toEqual([true, true]);
  });

  it("can say no: the team hears it at once, and the same person is not asked again", async () => {
    const rosa = await hire("rosa5");
    await h.direct("2026-10-03", "2026-10-05");
    await theirs(rosa);
    await post();
    const [clean] = await cleans();
    const no = () =>
      h.run((tx) =>
        declineClean(
          h.deps(),
          tx,
          h.ORG,
          { id: rosa, name: "Rosa" },
          { taskId: clean!.id, why: "My son is ill" },
        ),
      );
    expect(await no()).toBe(true);
    expect(await no()).toBe(false);
    expect(await cleans()).toMatchObject([{ who: null, state: "planned" }]);
    expect(await post()).toEqual([["ana@example.com", "staff_notice", "clean_declined"]]);
    expect(mails[0]!.params).toMatchObject({
      name: "Rosa",
      why: "\nThey wrote: “My son is ill”",
      url: `https://pms.example/operations/cleans/${clean!.id}`,
    });
    expect((await page(rosa)).jobs).toEqual([]);
    // saving the home again does not hand it back to them; the host still can, by name
    expect(await theirs(rosa)).toBe(0);
    await h.run((tx) =>
      giveClean(h.deps(), tx, h.ORG, { taskId: clean!.id, assigneeId: rosa, by: null }),
    );
    expect((await page(rosa)).jobs).toHaveLength(1);
  });

  it("hears the evening before what tomorrow brings, all of it in one mail", async () => {
    const rosa = await hire("rosa6", "en");
    await h.direct("2026-10-18", "2026-10-20");
    await theirs(rosa);
    await h.newListing({ address: { street: "Rua do Carmo 4", city: "Lisboa", country: "PT" } });
    await h.direct("2026-10-17", "2026-10-20");
    await h.direct("2026-10-20", "2026-10-22");
    await theirs(rosa);
    await post();
    const evening = () => tellOfTomorrow({ ...h.deps(), db: h.handle.db, log: h.log });
    h.clock.set("2026-10-19T14:00:00Z");
    expect(await evening()).toBe(0);
    h.clock.set("2026-10-19T16:20:00Z");
    expect(await evening()).toBe(1);
    expect(await post()).toEqual([["rosa6@example.com", "cleaner_notice", "cleans_tomorrow"]]);
    const lines = mails[0]!.params.list!.replace(/[\u2068\u2069]/g, "").split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^11:00 – 14:30 · Chiado Loft \d+ · Rua do Carmo 4, Lisboa$/);
    expect(lines[1]).toMatch(/^11:00 – · Chiado Loft \d+ · Rua Garrett 12, Lisboa$/);
    h.clock.set("2026-10-19T17:20:00Z");
    await evening();
    expect(await post()).toEqual([]);
  });

  it("reports a problem with its photos, which stay as long as it is open", async () => {
    const rosa = await hire("rosa7");
    await h.direct("2026-10-03", "2026-10-05");
    await theirs(rosa);
    await post();
    const [clean] = await cleans();
    const taskId = clean!.id;
    const photo = async (n: number) => {
      const r = await h.run((tx) =>
        addCleanPhoto(h.deps(), tx, h.ORG, { taskId, itemKey: null, bytes: jpeg(n) }),
      );
      return r.ok ? r.id : "";
    };
    const [stain, room] = [await photo(7), await photo(8)];
    const issue = await h.run((tx) =>
      reportFromClean(
        h.deps(),
        tx,
        h.ORG,
        { id: rosa, name: "Rosa" },
        {
          taskId,
          what: " A stain on the sofa ",
          photos: [stain],
        },
      ),
    );
    expect(await post()).toEqual([["ana@example.com", "staff_notice", "cleaner_problem"]]);
    const [job] = (await page(rosa)).jobs;
    expect(job).toMatchObject({ problems: ["A stain on the sofa"], photos: [room] });
    const repairs = <T>(fn: (r: DrizzleMaintenanceRepository) => Promise<T>) =>
      h.run((tx) => fn(new DrizzleMaintenanceRepository(tx, h.ORG)));
    const todo = await repairs((r) => r.list({ done: false, today: "2026-10-01" }));
    expect(todo.find((x) => x.id === issue)).toMatchObject({
      reportedVia: "cleaner",
      photos: [`/api/v1/cleans/photos/${stain}`],
    });

    const later = "2030-01-01T00:00:00Z";
    const erase = () => h.run((tx) => eraseOldCleanPhotos(tx, later));
    await erase();
    expect(await cleaning((r) => r.photos([taskId]))).toMatchObject([{ id: stain }]);
    await repairs(async (r) => {
      const done = { ...(await r.take(issue!))!, state: "closed" as const };
      await r.save(issue!, done, h.clock.now().toString());
    });
    await erase();
    expect(await cleaning((r) => r.photos([taskId]))).toEqual([]);
  });

  it("is let go: the link is dead, their jobs are nobody's, what they did stays theirs", async () => {
    const rosa = await hire("rosa8");
    await h.direct("2026-10-03", "2026-10-05");
    await h.direct("2026-10-08", "2026-10-10");
    await theirs(rosa);
    const url = (await h.run((tx) => cleanerUrl(h.deps(), tx, h.ORG, rosa)))!;
    const at = (u: string) => cleanerAt({ ...h.deps(), db: h.handle.db }, u.split("/clean/")[1]!);
    await cleaning((r) => r.renewLink(rosa));
    expect(await at(url)).toBeNull();
    const renewed = (await h.run((tx) => cleanerUrl(h.deps(), tx, h.ORG, rosa)))!;
    expect(await at(renewed)).toMatchObject({ id: rosa });

    h.clock.set("2026-10-05T10:00:00Z");
    const [first] = await cleans();
    await h.run((tx) =>
      tickClean(h.deps(), tx, h.ORG, rosa, { taskId: first!.id, done: ["beds"] }),
    );
    await h.run((tx) =>
      tx.execute(sql`update turnover_task set state = 'done' where id = ${first!.id}`),
    );
    expect(await cleaning((r) => r.remove(rosa, "2026-10-05"))).toHaveLength(1);
    expect(await at(renewed)).toBeNull();
    expect((await cleans()).map((c) => [c.date, c.who, c.state])).toEqual([
      ["2026-10-05", rosa, "done"],
      ["2026-10-10", null, "planned"],
    ]);
    // new cleans of the home wait for somebody to be named
    await h.direct("2026-10-12", "2026-10-14");
    expect((await cleans()).at(-1)).toMatchObject({ date: "2026-10-14", who: null });
    await expect(theirs(rosa)).rejects.toThrow("does not clean here");
  });
});
