import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  bookAlfama,
  hydrated,
  idOfAlfama,
  invite,
  join,
  linkOf,
  lisbonDay,
  samplePlaces,
  signUp,
} from "./sample";
import { fillDate, pickOption } from "./ui";

/**
 * The cleaning plan (spec 08 OPS-11 to OPS-14): who cleans where, how long it takes and how often
 * during a long stay, what is ticked off, a clean added by hand and one that nobody needs, on the
 * board, on the cleaner's phone, and for the host's assistant.
 */
test("the bookings plan the cleans, and the office says who, how and what else", async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(480_000);
  const slug = `clean-${Date.now().toString(36)}`;
  const orgId = await signUp(page, "Nuno", slug);
  test.skip(!(await samplePlaces(request, orgId)), "test hooks disabled");
  const drain = () => request.post("/api/v1/test/drain", { data: { orgId }, timeout: 180_000 });
  const said = (words: string | RegExp) =>
    expect(page.getByTestId("toast")).toContainText(words, { timeout: 20_000 });

  // a key for the assistant, while the password is fresh
  await page.goto("/settings/api");
  await page.getByLabel("Key name").fill("Claude");
  await pickOption(page, { label: "Access" }, { value: "full" });
  await page.getByRole("button", { name: "Create key" }).click();
  const key = (await page.getByTestId("api-key-secret").textContent())!.trim();

  const email = `rosa-${slug}@example.com`;
  await invite(page, email, "cleaner");
  const rosa = await join(
    browser,
    await linkOf(request, email),
    "Rosa Lima",
    "correct horse battery staple",
  );
  await expect(rosa.page.getByTestId("cleaner-app")).toBeVisible();

  await test.step("who cleans, and where", async () => {
    await page.goto("/operations/crews");
    await expect(page.getByTestId("alone")).toContainText("Rosa Lima");
    await hydrated(page.getByTestId("new-crew"));
    await page.getByTestId("new-crew").click();
    await page.getByLabel("Name of the crew").fill("Lisbon crew");
    await page.keyboard.press("Enter");
    await said("Lisbon crew is ready");
    const crew = page.locator('[data-crew="Lisbon crew"]');
    await expect(crew).toContainText("Nobody is in this crew yet");
    await page.getByLabel("Put Rosa Lima in a crew").selectOption({ label: "Lisbon crew" });
    await said("Rosa Lima is in Lisbon crew now");
    await expect(crew).toContainText("Rosa Lima");
    await expect(page.getByTestId("alone")).toHaveCount(0);
    // a town saves itself, and can be taken back
    await crew.getByRole("button", { name: "Lisbon", exact: true }).click();
    await said("Lisbon crew is suggested in Lisbon");
    await page.getByTestId("toast-action").click();
    await said("Back to how it was");
    await expect(crew.getByRole("button", { name: "Everywhere" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await crew.getByRole("button", { name: "Lisbon", exact: true }).click();
    await said("Lisbon crew is suggested in Lisbon");
  });

  await test.step("how places are cleaned, and what is ticked off", async () => {
    await page.getByTestId("habits-add").selectOption({ label: "Alfama Loft" });
    const alfama = page.locator('[data-habits="Alfama Loft"]');
    await alfama.getByTestId("habit-every").selectOption({ label: "Every 3 nights" });
    await said("Alfama Loft: saved");

    const list = page.locator('[data-list="changeover"]');
    await list.getByRole("button", { name: "Start with ours" }).click();
    const editor = page.getByTestId("list-editor");
    await editor.getByTestId("line-add").click();
    await page.keyboard.type("Water the plants");
    await editor.getByTestId("list-save").click();
    await said("The list is saved");
    await expect(list).toContainText("Water the plants");
    // and what only one place needs
    await page.getByTestId("list-add").selectOption({ label: "Alfama Loft" });
    await expect(editor).toBeVisible();
    await page.keyboard.type("Close the skylight");
    await editor.getByTestId("list-save").click();
    await expect(
      page.locator("[data-list]").filter({ hasText: "Alfama Loft · After a stay" }),
    ).toContainText("Close the skylight");
  });

  // seven nights: one clean on the fourth day, none the day before they leave, one when they do
  const [arrives, during, leaves] = [lisbonDay(2), lisbonDay(5), lisbonDay(9)];
  const booking = await bookAlfama(page, "Greta Holm", arrives, leaves);
  await drain();
  const lane = (day: string): Locator => page.locator(`[data-lane="${day}"]`);
  const board = async (day: string) => {
    await page.goto(`/operations?date=${day}`);
    await hydrated(page.getByTestId("add-clean-open"));
  };

  await test.step("a clean by hand, and one that nobody needs", async () => {
    await board(arrives);
    await expect(page.locator("[data-lane] [data-task]")).toHaveCount(1);
    await expect(lane(during)).toContainText("Mid-stay clean");
    await lane(lisbonDay(3)).getByTestId("add-on-day").click();
    const dialog = page.getByTestId("add-clean");
    await dialog.getByLabel("Place").selectOption({ label: "Casa do Largo" });
    await dialog.getByLabel("Room").selectOption({ label: "102" });
    await dialog.getByLabel("What").selectOption({ label: "Deep clean" });
    await expect(dialog.getByTestId("room-on-day")).toContainText("Empty");
    await dialog.getByLabel("Who", { exact: true }).selectOption({ label: "Rosa Lima" });
    await dialog.getByLabel("Note for whoever cleans").fill("The oven, please");
    await dialog.getByRole("button", { name: "Add", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await said("Deep clean added: Casa do Largo · 102");
    await expect(lane(lisbonDay(3)).locator('[data-state="assigned"]')).toContainText("102");

    await board(leaves);
    const last = lane(leaves).locator("[data-task]");
    await expect(last).toHaveCount(1);
    await last.getByTestId("assignee").selectOption("drop");
    await expect(last).toHaveCount(0, { timeout: 20_000 });
    await page.getByTestId("toast-action").click();
    await expect(last).toHaveCount(1, { timeout: 20_000 });
  });

  await test.step("on the phone: the hours, the note, and the list of this kind", async () => {
    const phone = rosa.page;
    await phone.goto("/cleaner");
    await hydrated(phone.locator('input[type="date"]'));
    await phone.locator('input[type="date"]').fill(lisbonDay(3));
    const task = phone.getByTestId("cleaner-task");
    await expect(task).toHaveCount(1);
    await expect(task).toContainText("Casa do Largo · 102");
    await expect(task).toContainText("Deep clean");
    await expect(task).toContainText("The oven, please");
    await phone.getByTestId("accept").click();
    await phone.getByTestId("on-site").click();
    // no list for deep cleans: the one after a stay does, without what the loft needs
    await expect(task).toContainText("Water the plants");
    await expect(task).not.toContainText("Close the skylight");
  });

  await test.step("the assistant: who cleans what, and the same changes", async () => {
    const alfama = await idOfAlfama(page);
    const headers = { authorization: `Bearer ${key}` };
    interface Row {
      cleanId: string;
      type: string;
      date: string;
      state: string;
      cleaner: { name: string } | null;
      suggested?: { cleanerId: string; name: string; because: string };
    }
    const cleans = async (): Promise<Row[]> => {
      const r = await request.get("/api/v1/cleans", {
        headers,
        params: { firstDay: arrives, lastDay: leaves, propertyId: alfama },
      });
      expect(r.status(), await r.text()).toBe(200);
      return ((await r.json()) as { cleans: Row[] }).cleans;
    };
    const post = async (path: string, data: Record<string, unknown>, status: number) => {
      const r = await request.post(`/api/v1${path}`, { headers, data });
      expect(r.status(), await r.text()).toBe(status);
      return (await r.json()) as Record<string, unknown>;
    };
    const planned = await cleans();
    expect(planned.map((c) => [c.type, c.date])).toEqual([
      ["mid_stay", during],
      ["departure", leaves],
    ]);
    const { cleanId, suggested } = planned[1]!;
    expect(suggested).toMatchObject({ name: "Rosa Lima" });
    const given = await post(
      `/cleans/${cleanId}/assign`,
      { propertyId: alfama, cleanerId: suggested!.cleanerId },
      200,
    );
    expect(given).toMatchObject({
      state: "assigned",
      before: null,
      cleaner: { name: "Rosa Lima" },
    });
    await post(`/cleans/${cleanId}/skip`, { propertyId: alfama }, 200);
    expect((await cleans()).map((c) => c.type)).toEqual(["mid_stay"]);
    await post(`/cleans/${cleanId}/skip`, { propertyId: alfama, needed: true }, 200);
    expect((await cleans())[1]).toMatchObject({ cleanId, cleaner: { name: "Rosa Lima" } });

    // several rooms: the answer says which there are, and a name is not an id
    const places = (await (
      await request.get("/api/v1/properties/inventory", { headers })
    ).json()) as Array<{ id: string; title: string }>;
    const largo = places.find((p) => p.title === "Casa do Largo")!.id;
    const add = { propertyId: largo, date: lisbonDay(4), kind: "inspection" };
    expect(JSON.stringify(await post("/cleans", add, 400))).toContain("several rooms");
    expect(JSON.stringify(await post("/cleans", { ...add, room: "999" }, 404))).toContain("102");
    await post("/cleans", { ...add, room: "102", note: "Before the family comes" }, 201);
    await post("/cleans", { ...add, room: "102" }, 409);
    expect(
      JSON.stringify(await post("/cleans", { ...add, propertyId: "Casa do Largo" }, 400)),
    ).toContain("not an id");

    // something broken, the room kept free, and fixed
    const broken = await post(
      "/repairs",
      {
        propertyId: largo,
        room: "102",
        description: "The shower does not drain",
        severity: "high",
        offSale: { firstNight: lisbonDay(20), lastNight: lisbonDay(21) },
      },
      201,
    );
    expect(broken).toMatchObject({ state: "open", roomOffSaleUntil: lisbonDay(22) });
    const fixed = await post(
      `/repairs/${String(broken["repairId"])}`,
      { propertyId: largo, contractor: "Canalizador Silva", costMinor: 8500, fixed: true },
      200,
    );
    expect(fixed).toMatchObject({ state: "closed", costMinor: 8500 });
    const open = (await (await request.get("/api/v1/repairs", { headers })).json()) as {
      total: number;
      people: Array<{ name: string }>;
    };
    expect(open.total).toBe(0);
    expect(open.people.map((p) => p.name)).toEqual(["Rosa Lima"]);
  });

  await test.step("a cancelled booking takes its cleans along, the next one brings its own", async () => {
    await cancel(page, booking);
    await drain();
    await board(leaves);
    await expect(lane(leaves).locator("[data-task]")).toHaveCount(0);
    await bookAlfama(page, "Marek Dvořák", lisbonDay(7), leaves);
    await drain();
    await board(leaves);
    await expect(lane(leaves).locator("[data-task]")).toHaveCount(1);
  });

  await test.step("nights kept free, never over a guest, and a room out of order", async () => {
    await page.goto("/operations/blocks");
    await hydrated(page.getByTestId("block-open"));
    const block = async (from: string, lastNight: string) => {
      await page.getByTestId("block-open").click();
      const dialog = page.getByTestId("block-dialog");
      await dialog.locator('select[name="room"]').selectOption({ label: "Alfama Loft" });
      await fillDate(dialog, "from", from);
      await fillDate(dialog, "lastNight", lastNight);
      await dialog.getByTestId("block-save").click();
      return dialog;
    };
    // the guest who has the room is named, and nothing is blocked
    const refused = await block(lisbonDay(6), lisbonDay(8));
    await expect(refused).toContainText("Marek Dvořák");
    await page.keyboard.press("Escape");
    await expect(refused).toHaveCount(0);
    await block(lisbonDay(40), lisbonDay(42));
    await said("Alfama Loft");
    const list = page.getByTestId("blocks").locator("li", { hasText: "Alfama Loft" });
    await expect(list).toContainText("3 nights");
    await expect(list).toContainText("Owner stay");
    // back on sale, and blocked again with one press
    await list.getByTestId("block-free").click();
    await said("is on sale again");
    await expect(list).toHaveCount(0);
    await page.getByTestId("toast-action").click();
    await expect(list).toHaveCount(1);
    // out of order: off sale on every night, with the stays that are still in it
    const room = page.locator('[data-room="Alfama Loft"]');
    await room.locator('select[name="status"]').selectOption("out_of_order");
    await said("coming stay");
    await page.getByTestId("toast-action").click();
    await expect(room.locator('select[name="status"]')).not.toHaveValue("out_of_order");
  });
  await rosa.ctx.close();
});

async function cancel(page: Page, booking: string): Promise<void> {
  await page.goto(`/reservations/${booking}`);
  const button = page.getByTestId("cancel-reservation");
  await hydrated(button);
  await button.click();
  await page.getByTestId("cancel-reservation-confirm").click();
  await expect(page.getByTestId("reservation-detail")).toHaveAttribute("data-status", "cancelled");
}
