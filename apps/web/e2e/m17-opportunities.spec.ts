import { expect, test } from "@playwright/test";
import { hydrated, lisbonDay, main, openThread, samplePlaces, signUp } from "./sample";
import { readLog } from "./ui";

/**
 * Opportunities (spec 11 §11.8; personas: the owner-operator, the `property_manager` and the
 * `revenue_manager`): Today says what is worth doing, one press does it and one takes it back,
 * what has its reason is put aside, and a guest is asked to stay on in their own language. The same
 * list answers the API, where nothing is written that somebody has not just seen.
 */
test.use({ actionTimeout: 30_000 });

interface Place {
  id: string;
  title: string;
  roomTypes: { id: string; ratePlans: { id: string }[] }[];
}
interface Listed {
  opportunityId: string;
  propertyId: string;
  property: string;
  nights: string[];
  doneWith: string | null;
}

test("free nights nobody could book are opened with one press, and a guest is asked to stay on", async ({
  page,
  request,
}) => {
  test.setTimeout(300_000);
  const orgId = await signUp(page, "Olga", `worth-${Date.now().toString(36)}`);
  test.skip(!(await samplePlaces(request, orgId)), "test hooks disabled");
  const places = (await (await page.request.get("/api/v1/properties/inventory")).json()) as Place[];
  const place = (title: string) => places.find((p) => p.title === title)!;
  /** A stay booked by telephone; days are counted from today. */
  const books = async (title: string, from: number, to: number, guest: object) => {
    const p = place(title);
    const [room] = p.roomTypes;
    const r = await page.request.post("/api/v1/reservations", {
      data: {
        ...{ propertyId: p.id, roomTypeId: room!.id, ratePlanId: room!.ratePlans[0]!.id },
        ...{ arrivalDate: lisbonDay(from), departureDate: lisbonDay(to), adults: 2, ...guest },
      },
    });
    expect(r.status(), await r.text()).toBe(201);
  };
  /** The calendar's answer for one night of the only rate a place has. */
  const night = async (title: string, date: string) => {
    const q = `propertyId=${place(title).id}&firstNight=${date}&lastNight=${date}`;
    const r = await page.request.get(`/api/v1/ari/calendar?${q}`);
    const { properties } = (await r.json()) as {
      properties: {
        roomTypes: { ratePlans: { nights: { minStay?: number; stopSell: boolean }[] }[] }[];
      }[];
    };
    return properties[0]!.roomTypes[0]!.ratePlans[0]!.nights[0]!;
  };
  const listed = async (kind: string) => {
    const r = await page.request.get(`/api/v1/opportunities?kind=${kind}`);
    expect(r.status()).toBe(200);
    return ((await r.json()) as { opportunities: Listed[] }).opportunities;
  };
  const toast = page.getByTestId("toast");
  const rows = (kind: string) => page.getByTestId(`group-${kind}`).getByTestId("opportunity");

  // two nights that lie alone between two stays, where the place asks for two at least
  await books("Alfama Loft", 12, 15, { guestName: "Ana Reis" });
  await books("Alfama Loft", 16, 19, { guestName: "Marc Dupont" });
  await books("Chiado Rooftop", 20, 22, { guestName: "Ivo Nowak" });
  await books("Chiado Rooftop", 23, 25, { guestName: "Nina Berg" });
  // somebody who leaves the day after tomorrow, with nobody after them
  await books("Belém Garden House", 0, 2, {
    ...{ guestName: "Claire Martin", email: "claire@example.com", language: "fr" },
  });
  const [lone, other, shut] = [lisbonDay(15), lisbonDay(22), lisbonDay(30)];
  // and a night that was closed, with no word why
  const closed = await page.request.put("/api/v1/ari/availability", {
    data: {
      ...{ propertyId: place("Foz Beach Flat").id, open: false },
      ...{ firstNight: shut, lastNight: shut },
    },
  });
  expect(closed.ok(), await closed.text()).toBe(true);

  await test.step("Today names the best of it and leads to the page", async () => {
    await page.goto("/");
    const card = main(page).getByTestId("worth-doing");
    await expect(card.getByTestId("worth-gap")).toContainText("2 places");
    await expect(card.getByTestId("worth-closed")).toBeVisible();
    await expect(card.getByTestId("worth-extend")).toBeVisible();
    await card.getByTestId("all-opportunities").click();
    await expect(page).toHaveURL(/\/calendar\/opportunities$/);
    await expect(page.getByTestId("within-reach")).toContainText("up to €");
  });

  await test.step("one press accepts a shorter stay on that night, and Undo has the old rule back", async () => {
    expect((await night("Alfama Loft", lone)).minStay).toBe(2);
    const row = rows("gap").filter({ hasText: "Alfama Loft" });
    await expect(row).toContainText("your minimum stay is 2 nights");
    await hydrated(row.getByTestId("take-opportunity"));
    await row.getByTestId("take-opportunity").click();
    await expect(toast).toContainText("Alfama Loft: 1 night opened to shorter stays");
    await expect(row).toHaveCount(0);
    expect((await night("Alfama Loft", lone)).minStay).toBe(1);
    await page.getByTestId("toast-action").click();
    await expect(toast).toContainText("Back to how it was.");
    await expect(row).toHaveCount(1);
    expect((await night("Alfama Loft", lone)).minStay).toBe(2);
  });

  await test.step("all of a kind at once, and taken back later from the list", async () => {
    await page.getByTestId("take-all-gap").click();
    await expect(page.getByTestId("group-gap")).toHaveCount(0);
    for (const [title, date] of [
      ["Alfama Loft", lone],
      ["Chiado Rooftop", other],
    ] as const)
      expect((await night(title, date)).minStay).toBe(1);
    await page.reload();
    const done = page.getByTestId("done-opportunities").getByTestId("press");
    await expect(done.first()).toContainText("2 places: 2 nights opened to shorter stays");
    await hydrated(done.first().getByTestId("undo-press"));
    await done.first().getByTestId("undo-press").click();
    await expect(rows("gap")).toHaveCount(2);
    expect((await night("Chiado Rooftop", other)).minStay).toBe(2);
  });

  await test.step("a night that is closed for a reason does not come up again", async () => {
    const row = rows("closed").filter({ hasText: "Foz Beach Flat" });
    await row.getByTestId("hide-opportunity").click();
    await expect(toast).toBeVisible();
    await expect(page.getByTestId("group-closed")).toHaveCount(0);
    await page.reload();
    await expect(rows("gap")).toHaveCount(2);
    await expect(page.getByTestId("group-closed")).toHaveCount(0);
    expect((await night("Foz Beach Flat", shut)).stopSell).toBe(true);
  });

  await test.step("the question to a guest is written in their language, and a person sends it", async () => {
    const row = rows("extend").filter({ hasText: "Belém Garden House" });
    const write = async (own: string) => {
      await hydrated(row.getByTestId("write-to-guest"));
      await row.getByTestId("write-to-guest").click();
      const text = page.getByTestId("ask-text");
      await expect(text).toHaveValue(/Bonjour Claire/);
      await text.fill(`${await text.inputValue()}\n\n${own}`);
      await page.getByTestId("send-ask").click();
      await expect(toast).toContainText("Your message to Claire leaves in half a minute.");
      await expect(row).toHaveCount(0);
    };
    await write("Ce message ne part pas.");
    await page.getByTestId("toast-action").click();
    await expect(toast).toContainText("Nothing was sent");
    await expect(row).toHaveCount(1);
    await write("Le petit-déjeuner est offert.");
    await expect(page.getByTestId("done-opportunities")).toContainText("Claire");
    await openThread(page, "Claire");
    const waiting = main(page).getByTestId("waiting-reply");
    await expect(waiting).toHaveCount(1);
    await expect(waiting).toContainText("Le petit-déjeuner est offert.");
  });

  await test.step("a script reads the same list, and does nothing it has not just read", async () => {
    const found = await listed("gap");
    expect(new Map(found.map((o) => [o.property, [o.nights, o.doneWith]]))).toEqual(
      new Map([
        ["Alfama Loft", [[lone], "take_opportunity"]],
        ["Chiado Rooftop", [[other], "take_opportunity"]],
      ]),
    );
    const { propertyId, opportunityId } = found.find((o) => o.property === "Chiado Rooftop")!;
    const take = (seen: string) =>
      page.request.post("/api/v1/opportunities/take", {
        data: { propertyId, opportunityId: seen },
      });
    const stale = await take(`${opportunityId}9`);
    expect(stale.status()).toBe(409);
    expect(await stale.json()).toMatchObject({ code: "opportunity_changed" });
    const taken = await take(opportunityId);
    expect(taken.status(), await taken.text()).toBe(200);
    expect((await night("Chiado Rooftop", other)).minStay).toBe(1);
    expect((await take(opportunityId)).status()).toBe(409);
    const { undoId } = (await taken.json()) as { undoId: string };
    const back = await page.request.post(
      `/api/v1/ari/bulk/${undoId}/undo?propertyId=${propertyId}`,
    );
    expect(back.status(), await back.text()).toBe(200);
    expect((await night("Chiado Rooftop", other)).minStay).toBe(2);
    expect(await listed("gap")).toHaveLength(2);
    // what was put aside on the page is put aside for the script as well
    expect(await listed("closed")).toEqual([]);
  });

  await test.step("on a phone everything of a row stays on the page", async () => {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto("/calendar/opportunities");
    await expect(rows("gap").first().getByTestId("take-opportunity")).toBeInViewport();
    const wide = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(wide).toBeLessThanOrEqual(390);
    await page.setViewportSize({ width: 1280, height: 800 });
  });

  await readLog(page, "ari:update_restriction", "message:send");
});
