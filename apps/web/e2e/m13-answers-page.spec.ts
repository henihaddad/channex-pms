import { expect, test } from "@playwright/test";
import {
  bookAlfama,
  hydrated,
  idOf,
  idOfAlfama,
  lisbonDay,
  main,
  samplePlaces,
  signUp,
  writes,
} from "./sample";

/**
 * The page behind the automatic answers (spec 09 §9.2c): what would have gone out last month, what
 * is written nowhere, a question to try, and when and what a place may answer by itself.
 */
test("a host sees what would have gone out, writes down what is missing, and says when", async ({
  page,
  request,
}) => {
  test.setTimeout(300_000);
  const stamp = Date.now().toString(36);
  const orgId = await signUp(page, "Nina", `page-${stamp}`);
  test.skip(!(await samplePlaces(request, orgId)), "test hooks disabled");
  const ana = await bookAlfama(page, "Ana Weber", lisbonDay(10), lisbonDay(12));
  const bruno = await bookAlfama(page, "Bruno Costa", lisbonDay(14), lisbonDay(16));
  const propertyId = await idOfAlfama(page);
  const parking = "Is there parking near the flat?";
  const chair = "Is there a high chair?";
  await writes(request, orgId, {
    ...{ propertyId, localBookingId: ana, guestName: "Ana Weber" },
    ...{ body: parking, minutesAgo: 8 },
  });
  await writes(request, orgId, {
    ...{ propertyId, localBookingId: bruno, guestName: "Bruno Costa" },
    ...{ body: chair, minutesAgo: 7 },
  });

  await page.goto("/inbox/automation");
  await main(page).getByRole("link", { name: "Open", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Automatic answers", level: 1 })).toBeVisible();

  // two questions, and one of them would have had its answer before anybody looked
  const back = main(page).getByTestId("look-back");
  await expect(back).toHaveAttribute("data-waited", "2");
  await expect(back).toContainText("1 of 2 questions would have had an answer without you.");
  const example = back.getByTestId("look-back-example");
  await expect(example.getByTestId("guest-said")).toHaveText(parking);
  await expect(example.getByTestId("guest-reads")).toContainText("Hi Ana,");
  await expect(example).toContainText("No answer yet");
  await hydrated(back.getByTestId("look-back-show"));
  await back.getByRole("radio", { name: "Left to you (1)" }).check({ force: true });
  await expect(example).toContainText("It is written nowhere: high chair.");

  // what is missing leads to where it is said, once for every guest
  const nowhere = main(page).getByTestId("nowhere-row");
  await expect(nowhere).toHaveCount(1);
  await expect(nowhere).toContainText("Is there a cot or a high chair?");
  await expect(nowhere).toContainText(`“${chair}”`);
  await nowhere.getByRole("link", { name: "Alfama Loft" }).click();
  const place = main(page).getByTestId("answer-property").filter({ hasText: "Alfama Loft" });
  const children = place.getByTestId("house-children");
  await expect(children).toBeVisible();
  await children.getByRole("radio", { name: "Yes" }).check({ force: true });
  await expect(page.getByTestId("toast")).toContainText("Alfama Loft is saved.");
  await expect(nowhere).toHaveCount(0);
  await expect(back).toContainText("2 of 2 questions would have had an answer without you.");

  // a question of one's own, before anything is switched on
  const tried = main(page).getByTestId("try-result");
  await main(page).getByTestId("try-iron").click();
  await expect(tried).toHaveAttribute("data-outcome", "goes");
  await expect(tried).toContainText("This would go out by itself, once you let it.");
  await expect(tried.getByTestId("guest-reads")).toContainText("Hi Ana,");

  // by itself, at night only, and the password stays with people
  await place.getByTestId("auto-answer").check();
  await expect(place).toHaveAttribute("data-on", "1");
  await place.getByTestId("auto-when").selectOption({ label: "Only at these hours" });
  await place.getByTestId("auto-from").selectOption("21:30");
  await expect(place.locator("summary")).toContainText("only 21:30 to 08:00");
  await place.getByTestId("topic-wifi").uncheck();
  await expect(async () => {
    await page.reload();
    await expect(place.getByTestId("auto-from")).toHaveValue("21:30", { timeout: 2_000 });
    await expect(place.getByTestId("topic-wifi")).not.toBeChecked({ timeout: 2_000 });
    await expect(place.getByTestId("topic-parking")).toBeChecked({ timeout: 2_000 });
  }).toPass();
  await expect(main(page).getByTestId("answer-figures")).toContainText("Nobody has asked anything");
  await main(page).getByTestId("try-text").fill("What is the Wi-Fi password?");
  await main(page).getByTestId("try-run").click();
  await expect(tried).toHaveAttribute("data-outcome", "left");
  await expect(tried).toContainText("You answer this yourself: Wi-Fi.");
});

test("a link to a guide opens the one that is written, whichever language it is in", async ({
  page,
  request,
}) => {
  test.setTimeout(300_000);
  const stamp = Date.now().toString(36);
  const orgId = await signUp(page, "Lea", `guide-${stamp}`);
  test.skip(!(await samplePlaces(request, orgId)), "test hooks disabled");
  const place = await idOf(page, "Foz Beach Flat");
  const language = (l: string) => main(page).getByTestId(`guide-locale-${l}`);
  await page.goto(`/properties/${place}/guide?section=parking`);
  await expect(language("en")).toHaveAttribute("aria-current", "page");
  // guests read eight languages, and a guide can be written in each of them
  await expect(main(page).locator('[data-testid^="guide-locale-"]')).toHaveCount(8);
  await language("nl").click();
  await expect(language("nl")).toHaveAttribute("aria-current", "page");
  await main(page).getByLabel("Where to park").fill("Parkeren kan voor de deur.");
  await main(page).getByTestId("save-guide").click();
  await expect(main(page).getByTestId("guide-preview")).toContainText("Parkeren kan voor de deur.");
  await page.goto(`/properties/${place}/guide?section=parking`);
  await expect(language("nl")).toHaveAttribute("aria-current", "page");
  await expect(main(page).getByTestId("guide-preview")).toContainText("Parkeren kan voor de deur.");
});
