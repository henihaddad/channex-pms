import { expect, test, type Page } from "@playwright/test";
import { bookAlfama, hydrated, idOfAlfama, lisbonDay, main, samplePlaces, signUp } from "./sample";
import { pickOption } from "./ui";

/**
 * Booking rules (spec 06 §6.4) for the owner-operator who cleans their own flat: no arrival for
 * tomorrow once the evening has come, a free day between two guests, and not next summer yet. What
 * the rules do is seen before they are saved, on the calendar and by the guest on the website; the
 * same rules go to other places in one save, and one press takes them back.
 */
const row = (page: Page, name: string) => page.getByTestId("rule-place").filter({ hasText: name });
const editor = (page: Page) => page.getByTestId("rules-editor");
const preview = (page: Page) => editor(page).getByTestId("rules-preview");
const look = (page: Page, date: string) => preview(page).locator(`[data-night="${date}"]`);
const choose = (page: Page, testId: string, value: string) =>
  pickOption(page, { locator: editor(page).getByTestId(testId) }, { value });

test("rules seen before they are saved, kept on every night, told to the guest, and taken back", async ({
  page,
  request,
}) => {
  test.setTimeout(420_000);
  const orgId = await signUp(page, "Vera", `rules-${Date.now().toString(36)}`);
  test.skip(!(await samplePlaces(request, orgId)), "test hooks disabled");
  await bookAlfama(page, "Hugo Prata", lisbonDay(10), lisbonDay(13));
  const alfama = await idOfAlfama(page);

  await page.goto("/calendar/rules");
  await expect(row(page, "Alfama Loft")).toContainText("Any free night");
  await hydrated(row(page, "Alfama Loft"));
  await row(page, "Alfama Loft").click();
  await expect(preview(page)).toHaveAttribute("data-state", "ready");
  await expect(look(page, lisbonDay(9))).toHaveAttribute("data-look", "open");
  await expect(look(page, lisbonDay(10))).toHaveAttribute("data-look", "taken");
  // a home rented whole has no second room to keep for direct guests
  await expect(editor(page).getByTestId("keep-rooms")).toHaveCount(0);

  // each choice shows on the coming weeks before anything is saved
  await choose(page, "gap-nights", "1");
  await expect(look(page, lisbonDay(9))).toHaveAttribute("data-look", "preparation");
  await expect(look(page, lisbonDay(13))).toHaveAttribute("data-look", "preparation");
  await expect(look(page, lisbonDay(14))).toHaveAttribute("data-look", "open");
  await choose(page, "notice-days", "2");
  await expect(look(page, lisbonDay(1))).toHaveAttribute("data-look", "notice");
  await expect(look(page, lisbonDay(2))).toHaveAttribute("data-look", "open");
  await choose(page, "window-months", "1");
  await expect(look(page, lisbonDay(34))).toHaveAttribute("data-look", "window");
  await expect(preview(page).getByTestId("rules-changes")).toContainText(
    "2 free nights are kept for preparation",
  );

  // closing by mistake keeps what was chosen
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("toast")).toContainText("not saved");
  await page.getByTestId("toast-action").click();
  await expect(look(page, lisbonDay(9))).toHaveAttribute("data-look", "preparation");
  await editor(page).getByTestId("save-rules").click();
  await expect(page.getByTestId("toast")).toContainText("Alfama Loft");
  await expect(row(page, "Alfama Loft")).toContainText("At least 2 days before arrival");
  await expect(row(page, "Alfama Loft")).toContainText("1 night free between stays");

  // the calendar says it on the nights, and that the host still can
  await page.goto(`/calendar?view=strip&propertyId=${alfama}`);
  await expect(main(page).getByTestId("grid-stats")).toContainText("loaded in", {
    timeout: 60_000,
  });
  const night = page.locator(`[data-cell$=":${lisbonDay(13)}"]`).first();
  await expect(async () => {
    await page.mouse.move(2, 2);
    await night.hover();
    await expect(page.getByTestId("night-card")).toContainText("between two stays", {
      timeout: 2_000,
    });
  }).toPass();

  // the guest hears why, not that the place is taken
  const ask = (from: number, to: number) =>
    page.goto(`/book/${alfama}?arrival=${lisbonDay(from)}&departure=${lisbonDay(to)}&adults=2`);
  await ask(1, 3);
  const none = page.getByTestId("no-offers");
  await expect(none).toContainText("It is too late to book an arrival on");
  await expect(none.getByTestId("other-date").first()).toBeVisible();
  await expect(page.getByTestId("date-arrival")).toHaveAttribute("min", lisbonDay(2));
  await ask(60, 62);
  await expect(none).toContainText("These dates open for booking on");
  await ask(13, 15);
  await expect(none).toContainText("Those exact dates cannot be booked");
  await expect(page.locator("#main")).toContainText("Book at least 2 days before you arrive.");

  // as many guests as the place sleeps can be picked, and a link with more of them is told so
  await ask(20, 22);
  const adults = page.locator('select[name="adults"]');
  const sleeps = await adults.locator("option").count();
  await adults.selectOption(String(sleeps));
  await page.waitForURL(new RegExp(`adults=${String(sleeps)}`));
  await expect(page.getByTestId("offer").first()).toBeVisible();
  await page.goto(`${page.url().replace(/&children=\d+/, "")}&children=1`);
  await expect(none).toContainText(`This place sleeps ${String(sleeps)}`);

  // the same rules for every place, and back again
  await page.goto("/calendar/rules");
  await hydrated(row(page, "Alfama Loft"));
  await row(page, "Alfama Loft").click();
  await editor(page).getByTestId("spread-open").click();
  const spread = page.getByTestId("spread-dialog");
  await spread.getByTestId("spread-window").uncheck({ force: true });
  await spread.getByTestId("spread-all").click();
  await spread.getByTestId("spread-save").click();
  await expect(page.getByTestId("toast")).toContainText("9 places saved");
  const largo = row(page, "Casa do Largo");
  await expect(largo).toContainText("1 night free between stays");
  await expect(largo).not.toContainText("ahead");
  await page.getByTestId("toast-action").click();
  await expect(page.getByTestId("toast")).toContainText("Back to how it was");
  await expect(largo).toContainText("Any free night");
  await expect(row(page, "Alfama Loft")).toContainText("1 night free between stays");

  // rooms kept for direct guests, where there is more than one
  await largo.click();
  await choose(page, "keep-rooms", "1");
  await choose(page, "release-days", "7");
  await expect(preview(page).getByTestId("rules-changes")).toContainText("your own site");
  await editor(page).getByTestId("save-rules").click();
  await expect(largo).toContainText("1 room for direct guests only");
});
