import { expect, test, type Page } from "@playwright/test";
import { hydrated, main, samplePlaces, signUp } from "./sample";

/**
 * Today that fixes itself (spec 11 §11.2a) and the cleaning board (spec 08 §8.6): what needs a
 * person is one line with its fix beside it, every fix says what it did and can be taken back,
 * and a clean without anybody comes with the cleaner who suits it.
 */
const need = (page: Page, id: string) =>
  page.locator(`[data-testid="need"][data-need="${id}"]`).first();
const done = (page: Page, id: string) =>
  page.locator(`[data-testid="need-done"][data-need="${id}"]`).first();

test("the morning: cleans get people, a guest arrives and another gets an answer, each with a way back", async ({
  page,
  request,
}) => {
  test.setTimeout(420_000);
  const slug = `today-${Date.now().toString(36)}`;
  const orgId = await signUp(page, "Marta", slug);
  test.skip(!(await samplePlaces(request, orgId)), "test hooks disabled");
  const people = await request.post("/api/v1/test/showcase", {
    data: { orgId, step: "people", pastDays: 45, futureDays: 30 },
    timeout: 240_000,
  });
  expect(people.status()).toBe(201);
  await request.post("/api/v1/test/drain", { data: { orgId, rollups: true }, timeout: 180_000 });

  await page.goto("/");
  await expect(page.getByTestId("needs")).toBeVisible({ timeout: 60_000 });

  // 1. cleans without anybody: the panel says who and why, one press gives them all
  const cleans = need(page, "cleaners");
  await expect(cleans).toBeVisible();
  await hydrated(page.getByTestId("look-cleaners"));
  await page.getByTestId("look-cleaners").click();
  const rows = page.getByTestId("panel-cleaners").getByTestId("clean");
  await expect(rows.first()).toBeVisible();
  const open = await rows.count();
  expect(open).toBeGreaterThan(0);
  const suggested = await rows
    .getByTestId("clean-who")
    .evaluateAll((all) =>
      all.map((n) => (n instanceof HTMLSelectElement ? n.selectedOptions[0]?.text : null)),
    );
  expect(suggested.some((name) => /Ana|Rui|Inês/.test(name ?? ""))).toBe(true);
  await page.getByTestId("assign-chosen").click();
  await expect(done(page, "cleaners")).toBeVisible({ timeout: 30_000 });

  // 2. the board agrees, and taking it back there and here means the same thing
  await page.getByTestId("undo-cleaners").click();
  await expect(done(page, "cleaners")).toHaveCount(0, { timeout: 30_000 });
  await expect(need(page, "cleaners")).toBeVisible();

  // 3. a guest arrives
  const guests = page.getByTestId("guests-today");
  const arriving = guests.getByTestId("mark-arrived");
  if ((await arriving.count()) > 0) {
    const before = await arriving.count();
    await arriving.first().click();
    await expect(page.getByTestId("toast")).toBeVisible({ timeout: 20_000 });
    await expect(arriving).toHaveCount(before - 1);
    await page.getByTestId("toast-action").click();
    await expect(arriving).toHaveCount(before, { timeout: 20_000 });
  }

  // 4. somebody waits for an answer: it is written, leaves in half a minute, and can be called back
  await page.getByTestId("look-guests").click();
  const waiting = page.getByTestId("waiting-guest").first();
  await expect(waiting).toBeVisible({ timeout: 30_000 });
  const box = waiting.getByTestId("today-reply");
  await box.fill("Good morning! Yes, that works. See you soon.");
  await waiting.getByTestId("today-send").click();
  await expect(waiting.getByTestId("call-back")).toBeVisible({ timeout: 20_000 });
  await waiting.getByTestId("call-back").click();
  await expect(waiting.getByTestId("today-reply")).toHaveValue(
    "Good morning! Yes, that works. See you soon.",
    { timeout: 20_000 },
  );
});

test("the cleaning board: choosing a person saves itself, and each day has an order", async ({
  page,
  request,
}) => {
  test.setTimeout(420_000);
  const slug = `board-${Date.now().toString(36)}`;
  const orgId = await signUp(page, "Nuno", slug);
  test.skip(!(await samplePlaces(request, orgId)), "test hooks disabled");
  const people = await request.post("/api/v1/test/showcase", {
    data: { orgId, step: "people", pastDays: 45, futureDays: 30 },
    timeout: 240_000,
  });
  expect(people.status()).toBe(201);
  await request.post("/api/v1/test/drain", { data: { orgId }, timeout: 180_000 });

  await page.goto("/operations");
  const planned = main(page).locator('[data-task][data-state="planned"]').first();
  await expect(planned).toBeVisible({ timeout: 60_000 });
  const id = (await planned.getAttribute("data-task"))!;
  const card = main(page).locator(`[data-task="${id}"]`);
  const who = card.getByTestId("assignee");
  await hydrated(who);
  await who.selectOption({ label: "Nuno (you)" });
  await expect(card).toHaveAttribute("data-state", "assigned", { timeout: 20_000 });
  await page.getByTestId("toast-action").click();
  await expect(card).toHaveAttribute("data-state", "planned", { timeout: 20_000 });

  // the crew's towns decide who is suggested, so the whole week can be given at once
  await page.getByTestId("assign-cleans").click();
  await expect(page.getByTestId("need-done")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("link", { name: "By cleaner" }).click();
  await expect(page.locator("[data-person]").first()).toBeVisible();
  const day = main(page).locator("[data-person] ol, [data-person] ul").first();
  await expect(day).toContainText(/\d{2}:\d{2}/);

  // where a crew works is a tap on its towns
  await page.goto("/operations/crews");
  const porto = main(page).locator('[data-crew="Porto crew"]');
  for (const [town, there] of [
    ["Porto", "true"],
    ["Lisbon", "false"],
  ] as const)
    await expect(porto.getByRole("button", { name: town, exact: true })).toHaveAttribute(
      "aria-pressed",
      there,
    );
});
