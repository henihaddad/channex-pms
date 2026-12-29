import { expect, test, type Page } from "@playwright/test";
import { hydrated, idOfAlfama, lisbonDay, main, samplePlaces, signUp } from "./sample";

/**
 * What cancelling costs (spec 10 BE-14, BE-18): the host says it once, the guest reads it before
 * they pay and keeps it when the host changes their mind, and a guest who came through a channel is
 * sent there, because only the channel can take the booking back.
 */
const euros = (text: string) => Number(text.replace(/[^\d.]/g, ""));
const dayMonth = (iso: string) =>
  new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }).format(
    new Date(`${iso}T12:00:00Z`),
  );

/** The host chooses the terms of one place, in the settings of its booking site. */
async function setTerms(
  page: Page,
  propertyId: string,
  terms: { kind: string; days?: string; share?: string },
): Promise<void> {
  await page.goto(`/properties/${propertyId}/booking-engine`);
  const kind = page.locator('select[name="cancelling"]');
  await kind.selectOption(terms.kind);
  if (terms.days) await page.locator('input[name="freeUntilDays"]').fill(terms.days);
  if (terms.share) await page.locator('input[name="lateFeePercent"]').fill(terms.share);
  // the bell asks for news with a request of its own: this is the answer to the form
  const saved = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().includes("/booking-engine"),
  );
  await page.getByTestId("save-engine-settings").click();
  await saved;
  await expect(kind).toHaveValue(terms.kind);
}

/** The stays a guest is offered from some days ahead to some later day. */
async function search(guest: Page, place: string, from: number, to: number): Promise<void> {
  await guest.goto(`/book/${place}?arrival=${lisbonDay(from)}&departure=${lisbonDay(to)}&adults=2`);
  await expect(guest.getByTestId("offer").first()).toBeVisible();
}

/** The first of them, held at the checkout, where the terms stand before they pay. */
async function hold(guest: Page): Promise<void> {
  await guest.getByTestId("book-offer").first().click();
  await expect(guest.getByTestId("quote")).toBeVisible();
}

/** A guest types their name and books what they are looking at. */
async function book(guest: Page, name: string, email: string): Promise<void> {
  const [first = "", last = ""] = name.split(" ");
  await guest.getByLabel("First name").fill(first);
  await guest.getByLabel("Last name").fill(last);
  await guest.getByLabel("Email", { exact: true }).fill(email);
  await guest.getByTestId("accept-terms").check();
  await guest.getByTestId("confirm-booking").click();
  await expect(guest.getByTestId("booking-confirmed")).toBeVisible();
}

test("a guest cancels on the terms they accepted, and a channel's guest is sent to the channel", async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(420_000);
  const slug = `cancel-${Date.now().toString(36)}`;
  const orgId = await signUp(page, "Ines", slug);
  test.skip(!(await samplePlaces(request, orgId)), "test hooks disabled");
  const alfama = await idOfAlfama(page);
  /** The guest's own page, by the link in the letter they got. */
  const openOwnPage = async (guest: Page, email: string) => {
    expect((await request.post("/api/v1/test/drain", { data: { orgId } })).ok()).toBe(true);
    const letter = await request.get("/api/v1/test/last-mail", {
      params: { template: "booking_confirmation", to: email },
    });
    const { mail } = (await letter.json()) as { mail: { params: { portalUrl: string } } };
    const link = new URL(mail.params.portalUrl);
    await guest.goto(link.pathname + link.search);
    await expect(guest.getByTestId("guest-stay")).toBeVisible();
  };

  // the host says it once, and the page of the place says it back
  await setTerms(page, alfama, { kind: "flexible", days: "5", share: "50" });
  await page.goto(`/properties/${alfama}`);
  await expect(page.getByTestId("house-policy")).toContainText("5 days before arrival");
  await expect(page.getByTestId("house-policy")).toContainText("50");

  // a guest reads until when it is free, before they choose and again before they pay
  const lastFree = dayMonth(lisbonDay(35));
  const ana = await (await browser.newContext({ locale: "en-GB" })).newPage();
  await search(ana, alfama, 40, 43);
  await expect(ana.getByTestId("offer").first()).toContainText(lastFree);
  await hold(ana);
  await expect(ana.locator("form")).toContainText(`free until ${lastFree}`);

  // the host changes their mind while the guest types: this guest keeps what they have read
  await setTerms(page, alfama, { kind: "non_refundable" });
  await book(ana, "Ana Silva", `ana-${slug}@example.com`);
  await openOwnPage(ana, `ana-${slug}@example.com`);
  await ana.locator("#cancel summary").click();
  await expect(ana.locator("#cancel")).toContainText("at no cost until");

  // whoever books from now on accepts the new terms
  const rui = await (await browser.newContext({ locale: "en-GB" })).newPage();
  await search(rui, alfama, 50, 53);
  await hold(rui);
  await expect(rui.locator("form")).toContainText("Non-refundable");
  await book(rui, "Rui Costa", `rui-${slug}@example.com`);
  await openOwnPage(rui, `rui-${slug}@example.com`);
  const cost = await rui.locator("#cancel summary").textContent();
  expect(euros(cost ?? "")).toBeGreaterThan(100);

  // the first guest cancels, asked once more before it is done, and owes nothing
  await hydrated(ana.getByTestId("cancel-booking"));
  await ana.getByTestId("cancel-booking").click();
  await expect(ana.getByTestId("guest-stay")).toContainText("cancelled");
  await expect(ana.locator("#cancel")).toHaveCount(0);

  // for the second it costs something that nobody asks for by itself: the host reads it on Today
  await rui.locator("#cancel summary").click();
  await hydrated(rui.getByTestId("cancel-booking"));
  await rui.getByTestId("cancel-booking").click();
  await expect(rui.getByTestId("guest-stay")).toContainText("cancelled");
  await page.goto("/");
  const owing = page.locator('[data-testid="need"][data-need="owing"]');
  await expect(owing).toContainText("Rui Costa should have paid €", { timeout: 60_000 });
  await expect(owing).toContainText("the cancellation is not paid yet");

  // a guest who came through a channel is told where to cancel, by the channel's name
  const booked = await request.post("/api/v1/test/booking", {
    data: {
      orgId,
      propertyId: alfama,
      guest: "Jonas Keller",
      nights: { [lisbonDay(60)]: 12_000, [lisbonDay(61)]: 12_000 },
    },
  });
  expect(booked.status()).toBe(201);
  await page.goto(`/reservations/${((await booked.json()) as { bookingId: string }).bookingId}`);
  await hydrated(main(page).getByTestId("open-portal"));
  const opened = page.waitForEvent("popup");
  await main(page).getByTestId("open-portal").click();
  const jonas = await opened;
  await expect(jonas.getByTestId("cancel-elsewhere")).toContainText("go to Booking.com");
  await expect(jonas.getByTestId("cancel-booking")).toHaveCount(0);
});
