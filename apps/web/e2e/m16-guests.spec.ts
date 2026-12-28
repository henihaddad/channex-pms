import { expect, test, type Page } from "@playwright/test";
import { fillDate } from "./ui";

/**
 * Guests (spec 08 §8.12): somebody who comes back through another channel is recognised, what the
 * team knows about them stands where it is needed, somebody who is not wanted back is noticed
 * before they arrive, and what is on file about a guest can be handed over and erased.
 */
const PASSWORD = "correct horse battery staple";

async function signUp(page: Page, stamp: string): Promise<string> {
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Gita");
  await page.getByLabel("Email").fill(`guests-${stamp}@example.com`);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByLabel("Organization name").fill("River Stays");
  await page.getByLabel("Web address").fill(`guests-${stamp}`);
  await page.getByLabel("Country", { exact: true }).selectOption("PT");
  await page.getByLabel("Currency", { exact: true }).selectOption("EUR");
  await page.getByRole("button", { name: "Start free" }).click();
  await expect(page.getByRole("heading", { name: /Welcome/ })).toBeVisible();
  return (await page.context().cookies()).find((c) => c.name === "pms_org")?.value ?? "";
}

/** So many days from today in Lisbon, where the listing is. */
const day = (n: number): string => {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Lisbon" }).format(new Date());
  return new Date(Date.parse(`${today}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
};

test("a guest comes back through another channel, is not wanted back, and one is forgotten", async ({
  page,
  request,
}) => {
  test.setTimeout(240_000);
  const stamp = Date.now().toString(36);
  const orgId = await signUp(page, stamp);
  const hooks = await request.post("/api/v1/test/drain", { data: { orgId } });
  test.skip(hooks.status() === 404, "test hooks disabled");
  await page.goto("/properties/new");
  await page.getByLabel("Property name").fill("Casa do Rio");
  await page.getByTestId("create-property").click();
  await expect(page.getByTestId("property-state")).toBeVisible();
  const propertyId = /properties\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await request.post("/api/v1/test/drain", { data: { orgId } });
  const book = async (
    channel: string,
    [from, to]: readonly [number, number],
    guest: { name: string; surname: string; email?: string; phone?: string; country?: string },
  ): Promise<string> => {
    const r = await page.request.post("/api/v1/test/booking", {
      data: { propertyId, arrival: day(from), departure: day(to), channel, guest },
    });
    expect(r.status()).toBe(201);
    return ((await r.json()) as { bookingId: string }).bookingId;
  };

  // Booking.com lends an address for the stay, Expedia gives none: the number says who it is
  const noa = { name: "Noa", surname: "Lindqvist", phone: "+46 70 123 45 67", country: "SE" };
  await book("Booking.com", [-40, -37], { ...noa, email: "nlind.4711@guest.booking.com" });
  const second = await book("Expedia", [-12, -9], { ...noa, phone: "0701234567" });
  const max = await book("Airbnb", [-30, -28], { name: "Max", surname: "Ott", country: "DE" });

  // one person with two stays, and another one
  await page.goto("/reservations/guests");
  const table = page.getByTestId("guests-table");
  await expect(table.locator("[data-guest]")).toHaveCount(2);
  await page.getByTestId("guest-pills").locator('[data-pill="returning"]').click();
  await expect(table.locator("[data-guest]")).toHaveCount(1);
  await expect(table).toContainText("Noa Lindqvist");
  await table.getByRole("link", { name: "Noa Lindqvist" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Noa Lindqvist");
  await expect(page.getByTestId("guest-stay-list").locator("[data-stay]")).toHaveCount(2);
  await expect(page).toHaveURL(/\/guests\/[0-9a-f-]{36}$/);
  const guestPage = page.url();
  const person = guestPage.split("/").at(-1)!;

  // what the team knows about them stands on every stay of theirs
  await page.locator('input[name="body"]').fill("Allergic to feathers");
  await page.getByTestId("save-guest-note").click();
  await expect(page.getByTestId("guest-notes")).toContainText("Allergic to feathers");
  await page.goto(`/reservations/${second}`);
  await expect(page.getByTestId("about-guest")).toContainText("Allergic to feathers");

  // not wanted back: with the reason, and with what can be done on the channel itself
  await page.getByTestId("guest-page").click();
  await expect(page).toHaveURL(guestPage);
  await page.getByTestId("open-bar").click();
  await page.locator("#bar-why").fill("Party with forty people");
  await page.getByTestId("bar-guest").click();
  await expect(page.getByTestId("guest-barred")).toContainText("Party with forty people");
  await expect(page.locator('[data-way="booking_com"]')).toBeVisible();

  // they book again on a channel, which asks nobody: the host hears of it before they come
  const again = await book("Booking.com", [20, 23], noa);
  await page.goto("/alerts");
  const alert = page.locator('[data-testid="alert-item"][data-type="barred_guest_booked"]');
  await expect(alert).toHaveCount(1);
  await expect(alert).not.toContainText("Noa");
  await page.goto(`/reservations/${again}`);
  await expect(page.getByTestId("unwanted-guest")).toHaveAttribute("data-by", "guest");
  await expect(page.getByTestId("unwanted-why")).toContainText("Party with forty people");

  // by phone, a colleague who does not know is told why, and may still decide otherwise
  await page.goto(`/reservations/new?propertyId=${propertyId}&guestId=${person}`);
  await expect(page.getByLabel("Full name")).toHaveValue("Noa Lindqvist");
  await expect(page.getByTestId("picked-unwanted")).toContainText("Party with forty people");
  await expect(page.getByTestId("create-booking")).toHaveText("Create it anyway");
  await page.goto(`/reservations/new?propertyId=${propertyId}`);
  await fillDate(page, "arrivalDate", day(40));
  await fillDate(page, "departureDate", day(42));
  await page.getByLabel("Full name").fill("Noa Lindqvist");
  await page.getByLabel("Phone").fill("0701234567");
  await expect(page.getByTestId("availability")).toHaveAttribute("data-state", "available");
  await expect(page.getByTestId("create-booking")).toHaveText("Create reservation");
  await page.getByTestId("create-booking").click();
  await expect(page.getByTestId("create-error")).toContainText("Party with forty people");
  await expect(page.getByTestId("create-booking")).toHaveText("Create it anyway");
  await expect(page.getByLabel("Phone")).toHaveValue("0701234567");
  await page.getByTestId("create-booking").click();
  await expect(page.getByTestId("reservation-detail")).toBeVisible();

  // ⌘K finds them by the whole name and leads to their page; all four stays are there
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByTestId("palette-input").fill("lindqvist noa");
  const hit = page.getByTestId("palette-item").first();
  await expect(hit).toContainText("Noa Lindqvist");
  await expect(hit).toContainText("Do not host again");
  await hit.click();
  await expect(page).toHaveURL(guestPage);
  await expect(page.getByTestId("guest-stay-list").locator("[data-stay]")).toHaveCount(4);

  // a mistake can be taken back, and the alert goes with it
  await page.getByTestId("welcome-guest").click();
  await page.getByTestId("welcome-guest-confirm").click();
  await expect(page.getByTestId("guest-barred")).toHaveCount(0);
  await page.goto("/alerts");
  await expect(alert).toHaveCount(0);

  // everything on file, on paper in the guest's own language, without the page around it
  await page.goto(`${guestPage}/copy?lang=ar`);
  await expect(page.getByTestId("guest-copy")).toHaveAttribute("dir", "rtl");
  await expect(page.getByTestId("guest-copy")).toContainText("Allergic to feathers");
  const file = await page.request.get(`/api/v1/guests/${person}/copy?notes=0`);
  expect(file.headers()["content-disposition"]).toContain("attachment");
  expect(await file.text()).toContain("Lindqvist");
  expect(await file.text()).not.toContain("feathers");

  // somebody asks to be forgotten: said first what goes and what stays, then the password
  await page.goto(`/reservations/${max}`);
  await page.getByTestId("guest-page").click();
  await expect(page).toHaveURL(/\/guests\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Max Ott");
  const maxPage = page.url();
  await page.getByTestId("erase-guest").click();
  await expect(page).toHaveURL(`${maxPage}/erase`);
  await page.request.post("/api/v1/test/forget-password");
  await page.reload();
  await expect(page.getByTestId("erase-goes")).toBeVisible();
  await expect(page.getByTestId("erase-stays")).toBeVisible();
  await page.getByTestId("erase-for-good").click();
  await page.getByRole("dialog").getByTestId("identity-password").fill(PASSWORD);
  await page.getByTestId("erase-for-good-confirm").click();
  await expect(page.getByTestId("guest-erased")).toBeVisible();
  await page.goto(maxPage);
  await expect(page.getByTestId("guest-is-erased")).toBeVisible();
  await page.goto(`/reservations/${max}`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Guest without a name");
  await page.goto("/reservations/guests?q=ott");
  await expect(page.locator("[data-guest]")).toHaveCount(0);
});
