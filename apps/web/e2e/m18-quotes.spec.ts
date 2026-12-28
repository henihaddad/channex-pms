import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

/** A price for one guest, behind a link that stays the same (spec 10 §10.5b). */
const PASSWORD = "correct horse battery staple";
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

interface Home {
  id: string;
  title: string;
  roomTypes: { id: string; ratePlans: { id: string }[] }[];
}

/** Two listings at EUR 80 and 85 a night, without a booking site. */
async function house(page: Page, request: APIRequestContext, name: string) {
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Lena");
  await page.getByLabel("Email").fill(`${name}-${stamp}@example.com`);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByLabel("Organization name").fill("Offer Co");
  await page.getByLabel("Web address").fill(`${name}-${stamp}`);
  await page.getByLabel("Country", { exact: true }).selectOption("PT");
  await page.getByLabel("Currency", { exact: true }).selectOption("EUR");
  await page.getByRole("button", { name: "Start free" }).click();
  await expect(page.getByRole("heading", { name: /Welcome/ })).toBeVisible();
  const orgId = (await page.context().cookies()).find((c) => c.name === "pms_org")?.value ?? "";
  const seeded = await request.post("/api/v1/test/seed-portfolio", {
    data: {
      orgId,
      count: 2,
      days: 90,
      titles: ["Harbour Flat", "River Flat"],
      cities: ["Porto", "Porto"],
    },
  });
  test.skip(seeded.status() === 404, "test hooks disabled");
  const drain = async () => {
    const r = await request.post("/api/v1/test/drain", { data: { orgId } });
    expect(r.ok(), await r.text()).toBe(true);
  };
  await drain();
  const homes = (await (await page.request.get("/api/v1/properties/inventory")).json()) as Home[];
  const at = (title: string) => {
    const h = homes.find((x) => x.title === title)!;
    const room = h.roomTypes[0]!;
    return { propertyId: h.id, roomTypeId: room.id, ratePlanId: room.ratePlans[0]!.id };
  };
  return {
    drain,
    at,
    guest: (first: string) => `${first}-${stamp}@example.com`,
    book: (title: string, from: number, to: number) =>
      page.request.post("/api/v1/reservations", {
        data: {
          ...at(title),
          arrivalDate: day(from),
          departureDate: day(to),
          adults: 2,
          guestName: "Somebody Else",
        },
      }),
  };
}

const addressOf = async (page: Page): Promise<string> =>
  new URL(await page.getByTestId("quote-address").inputValue()).pathname;

test("the dates are kept, the price changes under the same link, and the guest books it", async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(240_000);
  const h = await house(page, request, "offer");
  const flat = h.at("Harbour Flat");

  // what was typed for a reservation goes along to the quote
  await page.goto(
    `/reservations/new?propertyId=${flat.propertyId}&arrivalDate=${day(20)}&departureDate=${day(23)}&guest=Nora%20Holm`,
  );
  await page.getByTestId("quote-instead").click();
  await expect(page.getByTestId("quote-dates")).toHaveAttribute("data-state", "free");
  await expect(page.getByTestId("quote-name")).toHaveValue("Nora");
  await expect(page.locator('[data-line="nights"]')).toContainText("€240");
  await page.getByTestId("price-off-10").click();
  await expect(page.locator('[data-line="nights"]')).toContainText("€216");
  await page.getByTestId("quote-email").fill(h.guest("nora"));
  await page.getByTestId("quote-words").fill("As promised, ten percent less.");
  await page.getByTestId("quote-send").click();
  await expect(page.getByTestId("quote-outcome")).toHaveAttribute("data-outcome", "sent");
  const host = page.url().split("?")[0]!;
  const address = await addressOf(page);
  await h.drain();
  const sent = await request.get(
    `/api/v1/test/last-mail?template=quote_offer&to=${encodeURIComponent(h.guest("nora"))}`,
  );
  const { mail } = (await sent.json()) as { mail: { params: Record<string, string> } };
  expect(new URL(mail.params.url!).pathname).toBe(address);
  expect(mail.params).toMatchObject({ total: "€216", words: "As promised, ten percent less." });

  // nobody else can have the nights, and the calendar says for whom they are kept
  expect((await h.book("Harbour Flat", 21, 24)).status()).toBe(422);
  await page.goto(`/calendar?from=${day(18)}`);
  await expect(page.getByTestId("quote-bar")).toHaveText("Quote for Nora");

  const guestContext = await browser.newContext();
  const guest = await guestContext.newPage();
  await guest.goto(address);
  await expect(guest.getByTestId("offer-open")).toContainText("As promised, ten percent less.");
  await expect(guest.locator('[data-line="total"]')).toContainText("216.00");
  await expect(guest.getByTestId("offer-until")).toHaveAttribute("data-kept", "true");
  // the listing has no booking site, so nobody was ever asked for the other price
  await expect(guest.getByTestId("list-price")).toHaveCount(0);

  // the host sees that it was opened, and gives them a better price under the same link
  await expect(async () => {
    await page.goto(host);
    await expect(page.getByTestId("quote-standing")).toHaveAttribute("data-standing", "opened", {
      timeout: 1_000,
    });
  }).toPass({ timeout: 20_000 });
  await page.getByTestId("change-quote").click();
  await expect(page.getByTestId("quote-price")).toHaveValue("216");
  await page.getByTestId("quote-price").fill("200");
  await expect(page.locator('[data-line="nights"]')).toContainText("€200");
  await page.getByTestId("quote-self").click();
  await expect(page.getByTestId("quote-outcome")).toHaveAttribute("data-outcome", "saved");
  expect(await addressOf(page)).toBe(address);
  await guest.reload();
  await expect(guest.locator('[data-line="total"]')).toContainText("200.00");

  // the ordinary checkout, with the name filled in, although the site is off
  await guest.getByTestId("book-offer").click();
  await expect(guest.getByTestId("checkout-form")).toBeVisible();
  await expect(guest.getByTestId("back-to-offer")).toBeVisible();
  await expect(guest.getByTestId("quote-total")).toContainText("200.00");
  await expect(guest.locator('input[name="firstName"]')).toHaveValue("Nora");
  await expect(guest.locator('input[name="lastName"]')).toHaveValue("Holm");
  await expect(guest.locator('input[name="email"]')).toHaveValue(h.guest("nora"));
  await guest.getByTestId("accept-terms").check();
  await guest.getByTestId("confirm-booking").click();
  await expect(guest).toHaveURL(/\/book\/confirmed\//);
  await guest.goto(address);
  await expect(guest.getByTestId("offer-accepted")).toBeVisible();
  await guestContext.close();

  await page.goto(host);
  await expect(page.getByTestId("quote-standing")).toHaveAttribute("data-standing", "accepted");
  await page.getByTestId("quote-booking").click();
  await expect(page.getByTestId("reservation-detail")).toHaveAttribute("data-status", "new");
  await expect(page.getByTestId("money")).toContainText("€200");
});

test("a taken home leads to a free one, and an offer that is over says why", async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(240_000);
  const h = await house(page, request, "taken");
  expect((await h.book("Harbour Flat", 30, 33)).status()).toBe(201);
  await h.drain();

  const flat = h.at("Harbour Flat");
  await page.goto(
    `/reservations/quotes/new?propertyId=${flat.propertyId}&arrivalDate=${day(30)}&departureDate=${day(33)}`,
  );
  await expect(page.getByTestId("quote-dates")).toHaveAttribute("data-state", "taken");
  await expect(page.getByTestId("quote-send")).toBeDisabled();
  await page.getByTestId("other-home").click();
  await expect(page.getByTestId("quote-dates")).toHaveAttribute("data-state", "free");
  await expect(page.locator('[data-line="nights"]')).toContainText("€255");
  await page.getByTestId("quote-name").fill("Omar");
  await page.getByTestId("quote-keep").uncheck();
  await page.getByTestId("quote-self").click();
  await expect(page.getByTestId("quote-outcome")).toHaveAttribute("data-outcome", "saved");
  const host = page.url().split("?")[0]!;
  const address = await addressOf(page);

  const guestContext = await browser.newContext();
  const guest = await guestContext.newPage();
  await guest.goto(address);
  await expect(guest.getByTestId("offer-until")).toHaveAttribute("data-kept", "false");

  // the dates stayed on sale, and somebody else was faster
  expect((await h.book("River Flat", 31, 34)).status()).toBe(201);
  await h.drain();
  await guest.reload();
  await expect(guest.getByTestId("offer-gone")).toBeVisible();
  await page.goto(host);
  await expect(page.getByTestId("quote-standing")).toHaveAttribute("data-standing", "gone");

  // other dates under the same link, and then the host thinks better of it
  await page.getByTestId("change-quote").click();
  await page.getByTestId("date-arrival").fill(day(40));
  await page.getByTestId("date-departure").fill(day(42));
  await expect(page.getByTestId("quote-dates")).toHaveAttribute("data-state", "free");
  await page.getByTestId("quote-self").click();
  await expect(page.getByTestId("quote-outcome")).toHaveAttribute("data-outcome", "saved");
  await guest.reload();
  await expect(guest.getByTestId("offer-open")).toBeVisible();
  await page.getByTestId("withdraw-quote").click();
  await page.getByTestId("withdraw-quote-confirm").click();
  await expect(page.getByTestId("quote-outcome")).toHaveAttribute("data-outcome", "withdrawn");
  await guest.reload();
  await expect(guest.getByTestId("offer-withdrawn")).toBeVisible();
  await guest.goto("/offer/nobody-knows-this-one");
  await expect(guest.getByTestId("offer-invalid")).toBeVisible();
  await guestContext.close();
});

test("the assistant offers a price, is told where else is free, and takes it back", async ({
  page,
  request,
}) => {
  test.setTimeout(240_000);
  const h = await house(page, request, "agent");
  expect((await h.book("Harbour Flat", 30, 33)).status()).toBe(201);
  const ask = (title: string, more: object = {}) => {
    const { propertyId, ratePlanId } = h.at(title);
    return page.request.post("/api/v1/quotes", {
      data: {
        propertyId,
        ratePlanId,
        arrivalDate: day(30),
        departureDate: day(33),
        adults: 2,
        firstName: "Pia",
        ...more,
      },
    });
  };
  const taken = await ask("Harbour Flat");
  expect(taken.status()).toBe(409);
  const problem = (await taken.json()) as { code: string; detail: string };
  expect(problem.code).toBe("taken");
  expect(problem.detail).toContain("River Flat");

  expect((await ask("River Flat", { extras: [{ name: "Boat" }] })).status()).toBe(422);
  const made = await ask("River Flat", { percentOff: 20, goodForDays: 2 });
  expect(made.status(), await made.text()).toBe(201);
  const quote = (await made.json()) as { quoteId: string; totalMinor: number };
  expect(quote).toMatchObject({
    totalMinor: 20_400,
    currency: "EUR",
    sent: false,
    datesKeptFree: true,
    // there is no booking site that would ask another price
    bookingSiteAsksMinor: null,
  });
  const waiting = async () =>
    (
      (await (await page.request.get("/api/v1/quotes")).json()) as {
        quotes: { id: string; guest: string; state: string }[];
      }
    ).quotes;
  expect(await waiting()).toMatchObject([
    { id: quote.quoteId, guest: "Pia", state: "waiting for the guest" },
  ]);
  const { propertyId } = h.at("River Flat");
  const step = (data: object) =>
    page.request.post(`/api/v1/quotes/${quote.quoteId}`, { data: { propertyId, ...data } });
  expect((await step({ action: "extend", days: 5 })).status()).toBe(200);
  // there is no address to write to
  expect((await step({ action: "send_again" })).status()).toBe(409);
  expect(await (await step({ action: "withdraw" })).json()).toMatchObject({
    state: "taken back by the host",
    datesKeptFree: false,
  });
  expect(await waiting()).toEqual([]);
  expect((await h.book("River Flat", 30, 33)).status()).toBe(201);
});
