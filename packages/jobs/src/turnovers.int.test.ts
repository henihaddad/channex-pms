import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Id } from "@pms/core";
import { DrizzleOperationsRepository, schema, sql, withoutTenant } from "@pms/db";
import { openTestHouse, type TestHouse } from "./house.fixtures.js";
import { replanEveryHome } from "./operations.js";

/**
 * The clean after a stay (spec 08 OPS-1, OPS-3) when the stays around it change their mind:
 * somebody books the day the first guest leaves, cancels, books again. There is one clean on
 * that day all along, and whoever does it hears what is different.
 */
let h: TestHouse;
const CLEO = Id.next();

interface Clean {
  id: string;
  date: string;
  type: string;
  assignee: string | null;
}
/** The cleans somebody has to do. */
const cleans = () =>
  h.query<Clean>(
    sql`select id, date::text, type, assignee_id as assignee from turnover_task
        where property_id = ${h.at.propertyId} and state <> 'cancelled' order by date, type`,
  );
/** What the cleaner was told so far. */
const told = async () =>
  (
    await h.query<{ kind: string }>(
      sql`select payload->>'kind' as kind from outbox_event
          where type like 'notify.task_%' and payload->>'propertyId' = ${h.at.propertyId}
            and payload->>'to' = ${CLEO} order by occurred_at, id`,
    )
  ).map((n) => n.kind);
const what = (rows: readonly Clean[]) => rows.map((t) => [t.date, t.type, t.assignee]);
const cancel = (id: string, arrivalDate: string, departureDate: string) =>
  h.change(id, { status: "cancelled", arrivalDate, departureDate });
const give = (id: string) =>
  h.run((tx) => new DrizzleOperationsRepository(tx, h.ORG).assign(id, CLEO, null));

beforeAll(async () => {
  h = await openTestHouse("turnovers");
  await withoutTenant(h.handle.db, (tx) =>
    tx.insert(schema.user).values({
      id: CLEO,
      email: "cleo@example.com",
      name: "Cleo",
      passwordHash: "x",
      locale: "en",
    }),
  );
});
beforeEach(async () => {
  await h.newListing();
});
afterAll(() => h.close());

describe("one clean per flat and day", () => {
  it("stays with its cleaner when somebody books the day the guests leave, and when they cancel again", async () => {
    await h.direct("2026-10-05", "2026-10-12");
    const [clean] = await cleans();
    expect(clean).toMatchObject({ date: "2026-10-12", type: "departure" });
    await give(clean!.id);

    // the next guests arrive that day: the same clean, with less time for it
    const next = await h.direct("2026-10-12", "2026-10-15");
    expect(what(await cleans())).toEqual([
      ["2026-10-12", "changeover", CLEO],
      ["2026-10-15", "departure", null],
    ]);
    expect((await cleans())[0]!.id).toBe(clean!.id);
    expect(await told()).toEqual(["task_changed"]);

    // they cancel: somebody still leaves on the 12th, so somebody still cleans
    h.clock.advance("PT1H");
    await cancel(next, "2026-10-12", "2026-10-15");
    await h.work();
    expect(what(await cleans())).toEqual([["2026-10-12", "departure", CLEO]]);
    expect(await told()).toEqual(["task_changed", "task_changed"]);
  });

  it("comes back when a day needs it again", async () => {
    const first = await h.direct("2026-10-05", "2026-10-12");
    await cancel(first, "2026-10-05", "2026-10-12");
    await h.work();
    expect(await cleans()).toEqual([]);
    await h.direct("2026-10-09", "2026-10-12");
    expect(what(await cleans())).toEqual([["2026-10-12", "departure", null]]);
  });

  it("is put right at night when it went missing, and nobody is written to when nothing did", async () => {
    await h.direct("2026-10-05", "2026-10-12");
    await h.run((tx) =>
      tx.execute(
        sql`update turnover_task set state = 'cancelled' where property_id = ${h.at.propertyId}`,
      ),
    );
    expect(await cleans()).toEqual([]);
    const deps = { ...h.deps(), db: h.handle.db, log: h.log };
    expect(await replanEveryHome(deps)).toMatchObject({ corrected: 1, failed: 0 });
    expect(what(await cleans())).toEqual([["2026-10-12", "departure", null]]);
    expect(await replanEveryHome(deps)).toMatchObject({ corrected: 0, failed: 0 });
    expect(h.notices(await h.work())).toEqual([]);
    expect(await told()).toEqual([]);
  });
});
