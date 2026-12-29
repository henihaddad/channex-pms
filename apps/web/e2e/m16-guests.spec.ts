import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { hydrated, idOfAlfama, lisbonDay, main, samplePlaces, signUp, writes } from "./sample";
import { fillDate, readLog } from "./ui";

/**
 * Guests (spec 08 §8.12; personas: the `property_manager`, the `reservations_agent`, and whoever
 * answers for the data): somebody who comes back through another channel is recognised, what the
 * team knows about them stands where it is needed, somebody who is not wanted back is noticed
 * before they come, and what is on file about a guest can be handed over and erased.
 */
test.use({ actionTimeout: 30_000 });

interface Booked {
  channel: "BookingCom" | "AirBNB" | "Expedia";
  guest: string;
  reach: { email?: string; phone?: string; country?: string };
  /** The first and the last day, counted from today. */
  days: readonly [number, number];
}

/** A host with ten places, and guests who book Alfama Loft with a channel. */
async function host(page: Page, request: APIRequestContext, name: string) {
  const orgId = await signUp(page, name, `${name.toLowerCase()}-${Date.now().toString(36)}`);
  test.skip(!(await samplePlaces(request, orgId)), "test hooks disabled");
  const propertyId = await idOfAlfama(page);
  const drain = () =>
    request.post("/api/v1/test/drain", { data: { orgId }, timeout: 180_000 }).then(() => undefined);
  /** Returns the reservation. */
  const books = async ({ days: [from, to], ...b }: Booked): Promise<string> => {
    const nights: Record<string, number> = {};
    for (let day = from; day < to; day++) nights[lisbonDay(day)] = 14_500;
    const r = await request.post("/api/v1/test/booking", {
      data: { orgId, propertyId, nights, ...b },
    });
    expect(r.status()).toBe(201);
    await drain();
    return ((await r.json()) as { bookingId: string }).bookingId;
  };
  return { orgId, propertyId, drain, books };
}

/** From a reservation to the page of its guest. Returns the address of that page. */
async function guestOf(page: Page, bookingId: string): Promise<string> {
  await page.goto(`/reservations/${bookingId}`);
  await main(page).getByTestId("guest-page").click();
  await expect(page).toHaveURL(/\/reservations\/guests\/[0-9a-f-]{36}$/);
  return page.url();
}

const noa = { guest: "Noa Lindqvist", reach: { phone: "+46 70 123 45 67", country: "SE" } };
const heading = (page: Page) => page.getByRole("heading", { level: 1 });
const toast = (page: Page) => page.getByTestId("toast");

test("somebody who comes back through another channel is one guest, on every stay", async ({
  page,
  request,
}) => {
  test.setTimeout(300_000);
  const { books } = await host(page, request, "Gita");
  // Booking.com lends an address for the stay, Expedia gives none: the number says who it is
  await books({
    ...noa,
    channel: "BookingCom",
    reach: { ...noa.reach, email: "nlind.4711@guest.booking.com" },
    days: [-40, -37],
  });
  const second = await books({
    ...noa,
    channel: "Expedia",
    reach: { phone: "0701234567" },
    days: [-12, -9],
  });
  // and two who have only a name in common
  const ana = { guest: "Ana Silva", reach: { email: "ana@example.com", country: "PT" } };
  await books({ ...ana, channel: "AirBNB", days: [-30, -28] });
  await books({ ...ana, channel: "Expedia", reach: { country: "PT" }, days: [30, 32] });

  await page.goto("/reservations/guests");
  const guests = main(page).getByTestId("guests-table").locator("[data-guest]");
  await expect(guests).toHaveCount(3);
  await main(page).getByTestId("guest-pills").locator('[data-pill="returning"]').click();
  await expect(guests).toHaveCount(1);
  await expect(guests).toContainText("Noa Lindqvist");

  // whether the other two are one person is for somebody to say, and can be taken back
  await page.goto("/reservations/guests");
  await main(page).getByTestId("guest-doubles").getByRole("link").click();
  const pairs = main(page).getByTestId("same-guests").locator("[data-pair]");
  await expect(pairs).toHaveCount(1);
  await hydrated(pairs.getByTestId("say-same"));
  await pairs.getByTestId("say-same").click();
  await expect(toast(page)).toContainText("Joined");
  await expect(pairs).toHaveCount(0);
  await toast(page).getByRole("button", { name: "Undo" }).click();
  await expect(toast(page)).toContainText("Back to how it was");
  await expect(pairs).toHaveCount(1);
  await pairs.getByTestId("say-different").click();
  await expect(toast(page)).toContainText("Kept apart");
  await expect(pairs).toHaveCount(0);
  await page.reload();
  await expect(pairs).toHaveCount(0);

  // what is written about a guest stands on every stay of theirs
  const theirs = await guestOf(page, second);
  await expect(heading(page)).toHaveText("Noa Lindqvist");
  await expect(main(page).getByTestId("guest-stay-list").locator("[data-stay]")).toHaveCount(2);
  await hydrated(page.getByTestId("save-guest-note"));
  await main(page).locator('input[name="body"]').fill("Allergic to feathers");
  await page.getByTestId("save-guest-note").click();
  await expect(main(page).getByTestId("guest-notes")).toContainText("Allergic to feathers");
  await page.goto(`/reservations/${second}`);
  await expect(main(page).getByTestId("about-guest")).toContainText("Allergic to feathers");

  // the search finds them by their whole name, whichever way round, and leads to their page
  await hydrated(main(page).getByTestId("guest-page"));
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByTestId("palette-input").fill("lindqvist noa");
  const found = page.getByTestId("palette-item").filter({ hasText: "Noa Lindqvist" }).first();
  await expect(found).toContainText("Allergic to feathers");
  await found.click();
  await expect(page).toHaveURL(theirs);
});

test("a guest nobody wants back is noticed before they come, and not taken online", async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(420_000);
  const { propertyId, books, drain } = await host(page, request, "Hugo");
  const first = await books({ ...noa, channel: "BookingCom", days: [-12, -9] });
  const theirs = await guestOf(page, first);
  await hydrated(page.getByTestId("open-bar"));
  await page.getByTestId("open-bar").click();
  await page.locator("#bar-why").fill("Party with forty people");
  await page.getByTestId("bar-guest").click();
  const barred = main(page).getByTestId("guest-barred");
  await expect(barred).toContainText("Party with forty people");
  await expect(barred.locator('[data-way="booking_com"]')).toBeVisible();

  // a channel asks nobody: the host hears of the next booking before they come
  const again = await books({ ...noa, channel: "BookingCom", days: [20, 23] });
  await page.goto("/alerts");
  const alert = main(page).locator('[data-testid="alert-item"][data-type="barred_guest_booked"]');
  await expect(alert).toHaveCount(1);
  await expect(alert).not.toContainText("Noa");
  await page.goto(`/reservations/${again}`);
  const unwanted = main(page).getByTestId("unwanted-guest");
  await expect(unwanted).toHaveAttribute("data-by", "guest");
  await expect(unwanted).toContainText("Party with forty people");

  // a colleague who does not know is told why, and may still decide otherwise
  await page.goto(`/reservations/new?propertyId=${propertyId}`);
  const create = page.getByTestId("create-booking");
  await fillDate(page, "arrivalDate", lisbonDay(40));
  await fillDate(page, "departureDate", lisbonDay(42));
  await page.getByLabel("Full name").fill("Noa Lindqvist");
  await page.getByLabel("Phone").fill("0701234567");
  await expect(page.getByTestId("availability")).toHaveAttribute("data-state", "available");
  await expect(create).toHaveText("Create reservation");
  await create.click();
  await expect(page.getByTestId("create-error")).toContainText("Party with forty people");
  await expect(create).toHaveText("Create it anyway");
  await expect(page.getByLabel("Phone")).toHaveValue("0701234567");
  await create.click();
  await expect(page.getByTestId("reservation-detail")).toBeVisible();

  // our own page does not take them and says nothing of the reason; nobody is charged, and the
  // nights are free for the next one
  const noaOnline = await (await browser.newContext()).newPage();
  const stay = `/book/${propertyId}?arrival=${lisbonDay(60)}&departure=${lisbonDay(63)}&adults=2`;
  await noaOnline.goto(stay);
  await noaOnline.getByTestId("book-offer").first().click();
  await noaOnline.getByLabel("First name").fill("Noa");
  await noaOnline.getByLabel("Last name").fill("Lindqvist");
  await noaOnline.getByLabel("Email", { exact: true }).fill("noa@example.com");
  await noaOnline.getByLabel("Phone").fill("070 123 45 67");
  const card = noaOnline.getByLabel("Card", { exact: true });
  if (await card.isVisible()) await card.fill("tok_visa");
  await noaOnline.getByTestId("accept-terms").check();
  await noaOnline.getByTestId("confirm-booking").click();
  await expect(noaOnline.getByText("Please contact us directly")).toBeVisible();
  await expect(noaOnline.getByTestId("see-free")).toHaveCount(0);
  await expect(noaOnline.locator("body")).not.toContainText("Party");
  await drain();
  await noaOnline.goto(stay);
  await expect(noaOnline.getByTestId("book-offer").first()).toBeVisible();
  await page.goto("/alerts");
  await expect(
    main(page).locator('[data-testid="alert-item"][data-type="barred_guest_refused"]'),
  ).toHaveCount(1);

  // a mistake is taken back in one press, and the alerts go with it
  await page.goto(theirs);
  await hydrated(page.getByTestId("welcome-guest"));
  await page.getByTestId("welcome-guest").click();
  await expect(barred).toHaveCount(0);
  await expect(toast(page)).toContainText("You host Noa Lindqvist again");
  await page.goto("/alerts");
  await expect(main(page).locator('[data-type^="barred_guest"]')).toHaveCount(0);
});

test("a guest gets a copy of what is on file, and is forgotten", async ({ page, request }) => {
  test.setTimeout(300_000);
  const { orgId, propertyId, books } = await host(page, request, "Ines");
  const max = await books({
    channel: "AirBNB",
    guest: "Max Ott",
    reach: { country: "DE", phone: "+49 170 5551234" },
    days: [-30, -28],
  });
  await writes(request, orgId, {
    ...{ propertyId, localBookingId: max, guestName: "Max Ott" },
    body: "We left the blue suitcase",
  });
  const theirs = await guestOf(page, max);
  const person = theirs.split("/").at(-1)!;
  await hydrated(page.getByTestId("save-guest-note"));
  await main(page).locator('input[name="body"]').fill("Allergic to feathers");
  await page.getByTestId("save-guest-note").click();
  await expect(main(page).getByTestId("guest-notes")).toContainText("Allergic to feathers");

  // everything on file, in the guest's own language, and as a file without what the team wrote
  await page.goto(`${theirs}/copy?lang=ar`);
  const paper = main(page).getByTestId("guest-copy");
  await expect(paper).toHaveAttribute("dir", "rtl");
  await expect(paper).toContainText("Allergic to feathers");
  await expect(paper).toContainText("We left the blue suitcase");
  const file = await page.request.get(`/api/v1/guests/${person}/copy?notes=0`);
  expect(file.headers()["content-disposition"]).toContain("attachment");
  expect(await file.text()).toContain("blue suitcase");
  expect(await file.text()).not.toContain("feathers");

  // said first what goes and what stays, then the password
  await page.goto(theirs);
  await main(page).getByTestId("erase-guest").click();
  await expect(page).toHaveURL(`${theirs}/erase`);
  await page.request.post("/api/v1/test/forget-password");
  await page.reload();
  await expect(main(page).getByTestId("erase-goes")).toBeVisible();
  await expect(main(page).getByTestId("erase-stays")).toBeVisible();
  await expect(main(page).getByTestId("erase-elsewhere")).toContainText("Airbnb");
  await hydrated(page.getByTestId("erase-for-good"));
  await page.getByTestId("erase-for-good").click();
  await page.getByTestId("erase-for-good-confirm").click();
  const again = page.getByTestId("password-again");
  await again.getByLabel("Password").fill("correct horse battery staple");
  await again.getByTestId("password-confirm").click();
  await expect(main(page).getByTestId("guest-erased")).toBeVisible();

  // the stay is still in the accounts, and no word of them is left
  await page.goto(theirs);
  await expect(main(page).getByTestId("guest-is-erased")).toBeVisible();
  await expect(main(page).getByTestId("guest-stay-list").locator("[data-stay]")).toHaveCount(1);
  await page.goto(`/reservations/${max}`);
  await expect(heading(page)).toContainText("Guest without a name");
  await expect(main(page)).not.toContainText("suitcase");
  await page.goto("/reservations/guests?q=ott");
  await expect(main(page).locator("[data-guest]")).toHaveCount(0);
  await readLog(page, "guest:erase");
  await expect(main(page)).not.toContainText("Max Ott");
});
