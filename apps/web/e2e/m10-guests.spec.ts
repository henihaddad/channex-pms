import { expect, test } from "@playwright/test";
import { bookAlfama, hydrated, lisbonDay, main, samplePlaces, signUp } from "./sample";
import { pickOption } from "./ui";

/**
 * What guests see of a host (spec 09 §9.5a, spec 10 §10.3): the letters, shown as they will arrive
 * while the host types how to be reached; and the booking site on a phone, in the host's own
 * colour, with the towns, what tells the places apart, every photo, and the price kept in reach.
 */
test("the letters and the booking site carry the host's own name, colour and photos", async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(420_000);
  const slug = `guests-${Date.now().toString(36)}`;
  const orgId = await signUp(page, "Teresa", slug);
  test.skip(!(await samplePlaces(request, orgId)), "test hooks disabled");

  // a letter follows what is typed, before anything is saved
  await page.goto("/settings/guest-emails");
  const letter = main(page).getByTestId("letter");
  const paper = letter.getByTestId("letter-frame").contentFrame();
  await expect(paper.locator("body")).toContainText("Teresa Stays");
  await hydrated(main(page).getByTestId("contact-signature"));
  await main(page).getByTestId("contact-signature").fill("Teresa and Rui");
  await expect(paper.locator("body")).toContainText("Teresa and Rui");
  await main(page).getByTestId("contact-phone").fill("call me");
  await main(page).getByTestId("save-contact").click();
  await expect(main(page).getByTestId("contact-phone")).toHaveAttribute("aria-invalid", "true");
  await main(page).getByTestId("contact-phone").fill("+351 210 000 000");
  await main(page).getByTestId("save-contact").click();
  await expect(main(page).getByTestId("save-contact")).toBeDisabled();

  // any letter, in the guest's language, and one copy to look at in a real mailbox
  await letter.getByRole("radio", { name: "Payment due" }).check({ force: true });
  await expect(letter).toHaveAttribute("data-letter", "due");
  await pickOption(page, { testId: "pick-language" }, { value: "fr" });
  await expect(paper.locator("body")).toContainText("Bonjour");
  await letter.getByTestId("send-me").click();
  await expect
    .poll(async () =>
      (
        await request.get(
          `/api/v1/test/last-mail?template=payment_due&to=${encodeURIComponent(`${slug}@example.com`)}`,
        )
      ).status(),
    )
    .toBe(200);

  // the booking site: the host's colour, and the exact spot as a map gives it
  await page.goto("/properties");
  await main(page).getByRole("link", { name: "Alfama Loft" }).first().click();
  await expect(page).toHaveURL(/\/properties\/[0-9a-f-]{36}/);
  const alfama = page.url().match(/[0-9a-f-]{36}/)![0];
  const settings = `/properties/${alfama}/booking-engine`;
  await page.goto(settings);
  await page.locator('input[name="colour"]').fill("#b4532a");
  await page.locator('input[name="spot"]').fill("next to the castle");
  await page.getByTestId("save-engine-settings").click();
  await expect(main(page)).toContainText("Type two numbers such as");
  await page.goto(settings);
  await page.locator('input[name="colour"]').fill("#b4532a");
  await page
    .locator('input[name="spot"]')
    .fill("https://www.google.com/maps/place/x/@38.70,-9.10,15z/data=!8m2!3d38.71263!4d-9.12931");
  await page.getByTestId("save-engine-settings").click();
  await expect(page.locator('input[name="spot"]')).toHaveValue("38.71263, -9.12931");

  // a guest on a phone
  const phone = await browser.newContext({
    viewport: { width: 390, height: 780 },
    hasTouch: true,
    isMobile: true,
  });
  const guest = await phone.newPage();
  await guest.goto(`/book?org=${orgId}`);
  // the text of a <style> is no text to Playwright
  expect(await guest.getByTestId("host-colour").evaluate((n) => n.textContent)).toContain(
    "#b4532a",
  );
  const cards = guest.getByTestId("storefront-card");
  const all = await cards.count();
  expect(all).toBeGreaterThan(5);
  await guest.getByTestId("towns").getByRole("link", { name: /Porto/ }).click();
  await expect(guest).toHaveURL(/town=Porto/);
  await expect(cards).toHaveCount(2);
  await guest
    .getByTestId("towns")
    .getByRole("link", { name: /Everywhere/ })
    .click();
  await expect(cards).toHaveCount(all);
  await guest.getByText("Filters", { exact: false }).first().click();
  await guest.getByRole("checkbox", { name: "Garden", exact: true }).check({ force: true });
  await guest.getByTestId("search-submit").click();
  await expect(guest).toHaveURL(/with=/);
  await expect(cards.filter({ hasText: "Belém Garden House" })).toBeVisible();
  expect(await cards.count()).toBeLessThan(all);

  // every photo full size, and the price with its button until the booking card is reached
  await guest.goto(`/book/${alfama}`);
  await expect(guest.getByTestId("book-bar")).toBeVisible();
  await hydrated(guest.getByTestId("open-photo").first());
  await guest.getByTestId("open-photo").first().click();
  await expect(guest.getByTestId("photo-at")).toHaveText("1 / 6");
  await guest.getByTestId("photo-next").click();
  await expect(guest.getByTestId("photo-at")).toHaveText("2 / 6");
  await guest.keyboard.press("Escape");
  await expect(guest.getByTestId("photo-viewer")).toBeHidden();
  await guest.getByTestId("book-bar").getByRole("link").click();
  await expect(guest.getByTestId("book-bar")).toHaveCount(0);

  // dates that are taken lead to the ones beside them, not to a dead end
  await bookAlfama(page, "Jonas Keller", lisbonDay(40), lisbonDay(43));
  await guest.goto(`/book/${alfama}?arrival=${lisbonDay(40)}&departure=${lisbonDay(43)}&adults=2`);
  await expect(guest.getByTestId("no-offers")).toContainText("These can");
  await hydrated(guest.getByTestId("other-date").first());
  await guest.getByTestId("other-date").filter({ hasText: "Later" }).click();
  await expect(guest).toHaveURL(new RegExp(`arrival=${lisbonDay(43)}`));
  await expect(guest.getByTestId("date-arrival")).toHaveValue(lisbonDay(43));
  await expect(guest.getByTestId("book-offer")).toBeVisible();
  // a link kept too long, or cut short, still opens the page
  await guest.goto(`/book?org=${orgId}&arrival=2020-01-02&departure=2020-01-05`);
  await expect(guest.getByTestId("dates-problem")).toContainText("is over");
  await guest.goto(`/book/${alfama}?arrival=soon&departure=2027-02-31&adults=x`);
  await expect(guest.getByTestId("gallery")).toBeVisible();
  await phone.close();
});
