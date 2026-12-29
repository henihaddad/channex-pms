import { expect, test, type Page } from "@playwright/test";
import { hydrated, lisbonDay, main, samplePlaces, signUp } from "./sample";
import { pickOption } from "./ui";

/**
 * Who or what changed the price of a night, and having the old one back (spec 06 CAL-8): for one
 * night or for the whole change, on the strip, on a phone and through the API. What somebody has
 * decided since is never written over.
 */
interface Inventory {
  id: string;
  title: string;
  roomTypes: { ratePlans: { id: string }[] }[];
}
interface Explained {
  priceMinor: number;
  version: number;
  history: {
    changeId: string;
    how: string;
    by: string | null;
    nights: number;
    changes: { what: string; from: unknown; to: unknown }[];
    canPutBack: boolean;
  }[];
}

/** A key for a script of the host's, as they make it themselves. */
async function keyFor(page: Page, name: string, access: "full" | "read_only"): Promise<string> {
  await page.goto("/settings/api");
  await page.getByLabel("Key name").fill(name);
  await pickOption(page, { label: "Access" }, { value: access });
  await page.getByRole("button", { name: "Create key" }).click();
  const secret = page.getByTestId("api-key-secret");
  await expect(secret).toBeVisible();
  return (await secret.textContent())!.trim();
}

test("a night says who changed its price, and one press puts the old one back", async ({
  page,
  request,
}) => {
  test.setTimeout(300_000);
  const orgId = await signUp(page, "Rita", `history-${Date.now().toString(36)}`);
  test.skip(!(await samplePlaces(request, orgId)), "test hooks disabled");
  const places = (await (
    await page.request.get("/api/v1/properties/inventory")
  ).json()) as Inventory[];
  const loft = places.find((p) => p.title === "Alfama Loft")!;
  const standard = loft.roomTypes[0]!.ratePlans[0]!.id;
  const [d1, d2, d3, d4] = [7, 8, 9, 10].map((n) => lisbonDay(n)) as [
    string,
    string,
    string,
    string,
  ];
  const script = { authorization: `Bearer ${await keyFor(page, "Price script", "full")}` };
  const reader = { authorization: `Bearer ${await keyFor(page, "Reader", "read_only")}` };
  const explain = async (date: string): Promise<Explained> => {
    const q = new URLSearchParams({ propertyId: loft.id, ratePlanId: standard, date });
    return (await (
      await page.request.get(`/api/v1/pricing/explain?${q.toString()}`)
    ).json()) as Explained;
  };
  /** The script sets a price, as an integration or an assistant of the host's would. */
  const scripted = async (date: string, priceMinor: number) => {
    const set = await request.put("/api/v1/ari/prices", {
      headers: script,
      data: { propertyId: loft.id, firstNight: date, lastNight: date, priceMinor },
    });
    expect(set.ok(), await set.text()).toBe(true);
  };
  const before = (await explain(d2)).priceMinor;

  // a rate of its own that follows the standard one
  await page.goto(`/properties/${loft.id}`);
  await page.locator("#add-plan summary").click();
  const plan = page.getByTestId("derived-form");
  await hydrated(plan.locator('button[type="submit"]'));
  await plan.locator('input[name="title"]').fill("Non-refundable");
  await plan.locator('button[type="submit"]').click();
  await expect(main(page).getByText("Non-refundable").first()).toBeVisible();

  const strip = async () => {
    await page.goto(`/calendar?view=strip&from=${lisbonDay(5)}`);
    await expect(main(page).getByTestId("grid-stats")).toContainText("loaded in", {
      timeout: 60_000,
    });
  };
  const cell = (date: string) => page.locator(`[data-cell="${standard}:${date}"]`);
  const history = page.getByTestId("night-history");
  const changes = page.getByTestId("history-change");
  const toast = page.getByTestId("calendar-toast");

  await test.step("H on a night lists what was changed, by whom and from what", async () => {
    await strip();
    const was = await cell(d2).textContent();
    await cell(d2).click();
    await page.keyboard.press("h");
    await expect(page.locator("#night-history")).toBeFocused();
    await expect(page.getByTestId("history-empty")).toHaveText(
      "Nobody has changed this night yet.",
    );
    await page.keyboard.press("Escape");

    await cell(d1).click();
    await cell(d3).click({ modifiers: ["Shift"] });
    await page.getByTestId("panel-price").fill("130");
    await page.getByTestId("panel-save-price").click();
    await expect(cell(d3)).toContainText("130");
    // it stays open for whoever works with it
    await cell(d2).click();
    await expect(history).toHaveAttribute("data-night", d2);
    await expect(changes).toHaveCount(1);
    await expect(changes).toContainText("€130");
    await expect(changes).toContainText("Changed by Rita");
    await expect(changes).toContainText("One change of 3 nights");

    // one night goes back alone, as an ordinary change with its undo
    await changes.getByTestId("put-back").click();
    await expect(toast).toContainText("The night is as it was before.");
    await expect(cell(d2)).toHaveText(was!);
    await expect(cell(d3)).toContainText("130");
    await expect(changes).toHaveCount(2);
    await expect(changes.first()).toHaveAttribute("data-source", "put_back");
    await expect(changes.first()).toContainText("Put back by Rita");
    await page.keyboard.press("ControlOrMeta+z");
    await expect(cell(d2)).toContainText("130");
    await expect(changes).toHaveCount(3);
    await expect(changes.first()).toContainText("Undone by Rita");
  });

  await test.step("the whole change goes back, except where somebody has decided since", async () => {
    await scripted(d1, 14500);
    await strip();
    await cell(d1).click();
    await expect(changes.first()).toContainText("Changed by Price script (API key)");
    await cell(d3).click();
    await expect(history).toHaveAttribute("data-night", d3);
    await expect(changes.getByTestId("put-back-all")).toHaveText("Put 2 of them back");
    await changes.getByTestId("put-back-all").click();
    await expect(toast).toContainText(
      "2 nights are as they were before. 1 night stays: it has been changed since.",
    );
    await expect(cell(d1)).toContainText("145");
    await expect(cell(d2)).not.toContainText("130");
    await expect(cell(d3)).not.toContainText("130");
    expect((await explain(d2)).priceMinor).toBe(before);
  });

  await test.step("nothing is written over somebody who was faster", async () => {
    await cell(d1).click();
    await expect(changes).toHaveCount(2);
    await scripted(d1, 15500);
    await changes.first().getByTestId("put-back").click();
    await expect(toast).toContainText("has just been changed by somebody else");
    await expect(cell(d1)).toContainText("155");
    await expect(changes).toHaveCount(3);
  });

  await test.step("a rate that follows says where its price is put back", async () => {
    await page.getByRole("button", { name: "Show 1 more rate plan" }).click();
    const follower = page.locator('[role="gridcell"][aria-label*="Non-refundable"]');
    await follower.and(page.locator(`[data-cell$=":${d1}"]`)).click({ button: "right" });
    await page.getByRole("menuitem", { name: /What changed/ }).click();
    await expect(page.locator("#night-history")).toBeFocused();
    await expect(changes.first()).toContainText(
      "Follows Standard, changed by Price script (API key)",
    );
    await expect(changes.getByTestId("put-back")).toHaveCount(0);
    await expect(history).toContainText("open the same night of Standard");
  });

  await test.step("the host's assistant reads the same story and may ask before it acts", async () => {
    const told = await explain(d1);
    expect(told.history[0]).toMatchObject({
      how: "manual",
      by: "Price script",
      nights: 1,
      changes: [{ what: "rate", from: 14500, to: 15500 }],
      canPutBack: true,
    });
    const last = told.history[0]!;
    const ask = (headers: Record<string, string>, more: object = {}) =>
      request.post("/api/v1/pricing/put-back", {
        headers,
        data: { propertyId: loft.id, changeId: last.changeId, night: d1, ...more },
      });
    expect((await ask(reader, { confirm: true })).status()).toBe(403);
    const would = await ask(script);
    expect(await would.json()).toMatchObject({
      applied: false,
      nights: [{ date: d1, changes: [{ what: "rate", from: 15500, to: 14500 }] }],
      undoId: null,
    });
    expect((await explain(d1)).priceMinor).toBe(15500);
    const late = await ask(script, { confirm: true, version: told.version - 1 });
    expect(late.status()).toBe(409);
    const done = await ask(script, { confirm: true, version: told.version });
    expect(await done.json()).toMatchObject({ applied: true, undoId: expect.any(String) });
    expect((await explain(d1)).priceMinor).toBe(14500);
  });

  await test.step("on a phone it stands at the end of the sheet", async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/calendar?view=month&propertyId=${loft.id}&from=${d4}`);
    const day = page.locator(`[data-day="${d4}"]`);
    await expect(day).toBeVisible();
    await day.click();
    await expect(page.getByTestId("history-empty")).toBeVisible();
    await scripted(d4, 9900);
    await page.reload();
    await expect(day).toContainText("99");
    await day.click();
    await changes.getByTestId("put-back").click();
    await expect(page.getByTestId("toast")).toContainText("The night is as it was before.");
    await expect(day).not.toContainText("99");
    await page.getByTestId("toast-action").click();
    await expect(day).toContainText("99");
  });
});
