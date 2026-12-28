import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { bookAlfama, hydrated, idOfAlfama, lisbonDay, main, samplePlaces, signUp } from "./sample";
import { pickOption } from "./ui";

/**
 * Nothing sold twice (spec 06 §6.2a and §6.2b, spec 08 §8.4b). Two channels sell the same nights:
 * the host sees it, moves one guest to a free place, tells them, and can take a move back. And
 * rooms that are sold under two names close each other.
 */
interface Listing {
  id: string;
  title: string;
  roomTypes: { id: string; title: string; units: number; madeOf: { roomTypeId: string }[] }[];
}

const api = (page: Page) => {
  const get = async <T>(path: string): Promise<T> => {
    const r = await page.request.get(path);
    expect(r.status(), path).toBe(200);
    return (await r.json()) as T;
  };
  return {
    get,
    listing: async (title: string) =>
      (await get<Listing[]>("/api/v1/properties/inventory")).find((p) => p.title === title)!,
    /** How many of a room type are left, night by night. */
    left: async (propertyId: string, roomTypeId: string, firstNight: string, lastNight: string) => {
      const q = new URLSearchParams({ propertyId, firstNight, lastNight });
      const c = await get<{
        properties: { roomTypes: { id: string; available: Record<string, number> }[] }[];
      }>(`/api/v1/ari/calendar?${q.toString()}`);
      return Object.values(c.properties[0]!.roomTypes.find((r) => r.id === roomTypeId)!.available);
    },
    doubles: async () =>
      (await get<{ doubleBookings: { nights: string[] }[] }>("/api/v1/double-bookings"))
        .doubleBookings,
  };
};

/** A guest books on Booking.com, whatever the calendar here says. Returns the reservation. */
async function sells(
  request: APIRequestContext,
  orgId: string,
  b: { propertyId: string; guest: string; nights: string[] },
): Promise<string> {
  const r = await request.post("/api/v1/test/booking", {
    data: {
      orgId,
      propertyId: b.propertyId,
      guest: b.guest,
      nights: Object.fromEntries(b.nights.map((n) => [n, 14_500])),
    },
  });
  expect(r.status()).toBe(201);
  await request.post("/api/v1/test/drain", { data: { orgId }, timeout: 180_000 });
  return ((await r.json()) as { bookingId: string }).bookingId;
}

test("two channels sell the same nights: seen, moved, told, and moved back", async ({
  page,
  request,
}) => {
  test.setTimeout(300_000);
  const orgId = await signUp(page, "Nora", `nora-${Date.now().toString(36)}`);
  test.skip(!(await samplePlaces(request, orgId)), "test hooks disabled");
  const { get, listing, doubles } = api(page);

  // Clara has the loft, and Booking.com sells it to somebody else for the same nights
  const [from, second, to] = [lisbonDay(5), lisbonDay(6), lisbonDay(7)];
  await bookAlfama(page, "Clara Costa", from, to);
  await request.post("/api/v1/test/drain", { data: { orgId } });
  expect(await doubles()).toEqual([]);
  const propertyId = await idOfAlfama(page);
  const nights = [from, second];
  const bookingId = await sells(request, orgId, { propertyId, guest: "Mateus Oliveira", nights });
  expect((await doubles()).map((d) => d.nights)).toEqual([nights]);

  // on the calendar the two lie side by side, both marked
  const bar = page.locator(`[data-testid="booking-bar"][href*="${bookingId}"]`);
  const twice = page.locator('[data-testid="booking-bar"][data-double]');
  const onCalendar = async () => {
    await page.goto(`/calendar?view=strip&from=${lisbonDay(3)}`);
    await expect(main(page).getByTestId("grid-stats")).toContainText("loaded in", {
      timeout: 60_000,
    });
  };
  await onCalendar();
  await expect(twice).toHaveCount(2);

  // Today says it before anything else, names both, and leads to the way out
  await page.goto("/");
  const alarm = page.locator('[data-testid="need"]').first();
  await expect(alarm).toHaveAttribute("data-need", "clash");
  await expect(alarm).toContainText("Alfama Loft");
  await expect(alarm).toContainText("Mateus");
  await page.goto(`/reservations/${bookingId}`);
  await expect(page.getByTestId("clash-note")).toContainText("Alfama Loft");
  await page.getByTestId("settle-clash").click();

  // both guests side by side; the free places with what each one changes
  const clash = page.getByTestId("clash");
  await expect(clash).toContainText("Mateus");
  await expect(clash).toContainText("Clara");
  const place = page.getByTestId("move-place").first();
  await expect(place.getByRole("radio")).toBeChecked();
  const there = (await place.locator("strong").first().innerText()).trim();
  await expect(page.getByTestId("move-effects")).toContainText(there);
  await hydrated(page.getByTestId("move-go"));
  await page.getByTestId("move-go").click();

  // moved: nobody is booked twice any more, and the page says what the channel still shows
  const note = page.getByTestId("moved-note");
  await expect(note).toContainText("Alfama Loft");
  await expect(note).toContainText("Booking.com");
  await expect(page.getByTestId("clash-note")).toHaveCount(0);
  await expect(page.getByTestId("move-back")).toHaveCount(0);
  expect(await doubles()).toEqual([]);

  // the message to the guest is written; a person reads it and sends it
  await page.getByTestId("tell-guest").click();
  await expect(page).toHaveURL(/\/inbox\?/);
  const body = main(page).getByTestId("guest-body");
  await expect(body).toHaveValue(/Mateus/);
  await hydrated(main(page).getByTestId("send-guest"));
  await main(page).getByTestId("send-guest").click();
  await expect(body).toHaveValue("");
  await page.goto(`/reservations/${bookingId}`);
  await expect(note).toHaveAttribute("data-told", "true");
  await onCalendar();
  await expect(bar.first()).toBeVisible();
  await expect(twice).toHaveCount(0);

  // a stay whose old place stays free goes back with one press
  const chiado = await listing("Chiado Rooftop");
  const other = await sells(request, orgId, {
    propertyId: chiado.id,
    guest: "Anneke de Vries",
    nights: [lisbonDay(12), lisbonDay(13)],
  });
  const { places } = await get<{ places: { roomTypeId: string }[] }>(
    `/api/v1/reservations/${other}/places`,
  );
  const moved = await page.request.post(`/api/v1/reservations/${other}/move`, {
    data: { propertyId: chiado.id, roomTypeId: places[0]!.roomTypeId },
  });
  expect(moved.status(), await moved.text()).toBe(200);
  await page.goto(`/reservations/${other}`);
  await expect(note).toContainText("Chiado Rooftop");
  await hydrated(page.getByTestId("move-back"));
  await page.getByTestId("move-back").click();
  await page.getByTestId("move-back-confirm").click();
  await expect(note).toHaveCount(0);
});

test("two doubles that are also sold as one suite: one closes the other", async ({
  page,
  request,
}) => {
  test.setTimeout(300_000);
  const orgId = await signUp(page, "Casa", `casa-${Date.now().toString(36)}`);
  test.skip(!(await samplePlaces(request, orgId)), "test hooks disabled");
  const { listing, left, doubles } = api(page);
  const casa = await listing("Casa do Largo");
  const type = (title: string) => casa.roomTypes.find((r) => r.title === title)!;
  const [suite, twin] = [type("Family Suite"), type("Twin Room")];
  expect(suite.madeOf).toEqual([]);

  // the form says what will change before anything does
  await page.goto("/properties/combined");
  await page.getByTestId("combine-new").click();
  await expect(page.getByTestId("combine-form")).toBeVisible();
  await hydrated(page.getByTestId("combine-whole"));
  await pickOption(page, { testId: "combine-whole" }, { value: suite.id });
  const part = page.locator(`[data-testid="combine-part"][data-room-type-id="${twin.id}"]`);
  await part.getByRole("checkbox").check();
  await part.getByRole("spinbutton").fill("2");
  await expect(page.getByTestId("combine-effects").getByRole("listitem").first()).toBeVisible();
  expect((await listing("Casa do Largo")).roomTypes.flatMap((r) => r.madeOf)).toEqual([]);
  await page.getByTestId("combine-go").click();
  await expect(page).toHaveURL(/\/properties\/combined$/);
  const row = page.getByTestId("combination");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Family Suite");

  // a guest in one of the two rooms closes the suite, and the calendar says why
  const nights = [lisbonDay(8), lisbonDay(9)];
  expect(await left(casa.id, suite.id, nights[0]!, nights[1]!)).toEqual([1, 1]);
  await page.goto("/reservations/new");
  await pickOption(
    page,
    { locator: page.locator('select[name="propertyId"]') },
    { label: "Casa do Largo" },
  );
  await expect(page.locator('select[name="roomTypeId"] option', { hasText: "Twin" })).toHaveCount(
    1,
  );
  await pickOption(page, { locator: page.locator('select[name="roomTypeId"]') }, { label: /Twin/ });
  await page.getByTestId("date-arrivalDate").fill(nights[0]!);
  await page.getByTestId("date-departureDate").fill(lisbonDay(10));
  await page.getByLabel("Full name").fill("Ilse Bakker");
  await page.getByTestId("create-booking").click();
  await expect(page.getByTestId("reservation-detail")).toBeVisible();
  await request.post("/api/v1/test/drain", { data: { orgId } });
  expect(await left(casa.id, twin.id, nights[0]!, nights[1]!)).toEqual([1, 1]);
  expect(await left(casa.id, suite.id, nights[0]!, nights[1]!)).toEqual([0, 0]);
  expect(await doubles()).toEqual([]);
  await page.goto(`/calendar?view=strip&from=${lisbonDay(6)}`);
  await expect(page.getByTestId("taken-bar").first()).toBeVisible({ timeout: 60_000 });

  // sold separately again, the suite is free
  await page.goto("/properties/combined");
  await row.getByRole("link", { name: /Change/ }).click();
  await hydrated(page.getByTestId("combine-apart"));
  await page.getByTestId("combine-apart").click();
  await page.getByTestId("combine-apart-confirm").click();
  await expect(page).toHaveURL(/\/properties\/combined$/);
  await expect(row).toHaveCount(0);
  expect(await left(casa.id, suite.id, nights[0]!, nights[1]!)).toEqual([1, 1]);
});
