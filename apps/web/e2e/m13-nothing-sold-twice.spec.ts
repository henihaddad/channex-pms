import { expect, test, type Page } from "@playwright/test";

/**
 * Nothing sold twice (spec 06 §6.2a and §6.2b, spec 08 §8.4b). Two channels sell the same nights:
 * the host sees it, moves one guest to a free place, tells them, and can take it back. And a house
 * that is also sold room by room closes by itself.
 */
async function openSample(page: Page, name: string): Promise<void> {
  const stamp = Date.now().toString(36);
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Nora");
  await page.getByLabel("Email").fill(`${name}-${stamp}@example.com`);
  await page.getByLabel("Password").fill("correct horse battery staple");
  await page.getByLabel("Organization name").fill("Two Doors");
  await page.getByLabel("Web address").fill(`${name}-${stamp}`);
  await page.getByLabel("Country", { exact: true }).selectOption("PT");
  await page.getByLabel("Currency", { exact: true }).selectOption("EUR");
  await page.getByRole("button", { name: "Start free" }).click();
  await expect(page.getByRole("heading", { name: /Welcome/ })).toBeVisible();
  await page.getByTestId("sample-open").click();
  await expect(page.getByTestId("sample-banner")).toBeVisible({ timeout: 90_000 });
}

const plus = (day: string, n: number): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

interface Listing {
  id: string;
  title: string;
  roomTypes: {
    id: string;
    title: string;
    units: number;
    madeOf: { roomTypeId: string; units: number }[];
    ratePlans: { id: string }[];
  }[];
}

interface Stay {
  id: string;
  arrival: string;
  departure: string;
  guest: string;
}

const api = (page: Page) => {
  const get = async <T>(path: string): Promise<T> => {
    const r = await page.request.get(path);
    expect(r.status(), path).toBe(200);
    return (await r.json()) as T;
  };
  /** Who arrives in `days` days or later, the first to come first. */
  const coming = async (propertyId: string, days: number): Promise<Stay[]> => {
    const from = plus(new Date().toISOString().slice(0, 10), days);
    const q = new URLSearchParams({ propertyId, from, status: "active", limit: "100" });
    const { reservations } = await get<{ reservations: Stay[] }>(
      `/api/v1/reservations?${q.toString()}`,
    );
    return reservations.sort((a, b) => a.arrival.localeCompare(b.arrival));
  };
  const places = async (stay: string) =>
    (
      await get<{ places: { roomTypeId: string; city: string }[] }>(
        `/api/v1/reservations/${stay}/places`,
      )
    ).places;
  return {
    get,
    coming,
    places,
    /** The next of them for whose nights another flat in town is free, too. */
    comingWithAWayOut: async (propertyId: string, days: number, city: string): Promise<Stay> => {
      for (const stay of await coming(propertyId, days))
        if ((await places(stay.id))[0]?.city === city) return stay;
      throw new Error(`Every flat in ${city} is taken whenever somebody comes`);
    },
    listing: async (title: string) => {
      const all = await get<{ properties: Listing[] } | Listing[]>("/api/v1/properties/inventory");
      return (Array.isArray(all) ? all : all.properties).find((p) => p.title === title)!;
    },
    /** How many of a room type are left, night by night. */
    left: async (propertyId: string, roomTypeId: string, firstNight: string, lastNight: string) => {
      const q = new URLSearchParams({ propertyId, firstNight, lastNight });
      const c = await get<{
        properties: { roomTypes: { id: string; available: Record<string, number> }[] }[];
      }>(`/api/v1/ari/calendar?${q.toString()}`);
      return c.properties[0]!.roomTypes.find((r) => r.id === roomTypeId)!.available;
    },
    doubles: async () =>
      (await get<{ doubleBookings: { nights: string[] }[] }>("/api/v1/double-bookings"))
        .doubleBookings,
  };
};

test("two channels sell the same nights: seen, moved, told, and moved back", async ({ page }) => {
  test.setTimeout(180_000);
  await openSample(page, "nora");
  const { get, coming, comingWithAWayOut, places, listing, doubles } = api(page);
  expect(await doubles()).toEqual([]);

  // a guest who comes in a while, and a second one who books the same nights somewhere else
  const alfama = await listing("Alfama Terrace");
  const first = await comingWithAWayOut(alfama.id, 7, "Lisbon");
  const crossed = await page.request.post("/api/v1/test/booking", {
    data: {
      propertyId: alfama.id,
      arrival: first.arrival,
      departure: first.departure,
      channel: "BookingCom",
      guest: { name: "Mateus", surname: "Oliveira" },
    },
  });
  test.skip(crossed.status() === 404, "test hooks disabled");
  const { bookingId } = (await crossed.json()) as { bookingId: string };
  expect((await doubles()).map((d) => d.nights[0])).toEqual([first.arrival]);

  // on the calendar the two lie side by side, both marked
  const onCalendar = `/calendar?from=${plus(first.arrival, -1)}&days=14&view=strip`;
  const bar = page.locator(`a[data-testid="booking-bar"][href="/reservations/${bookingId}"]`);
  const crossedBars = page.locator('[data-testid="booking-bar"][data-double]');
  await page.goto(onCalendar);
  await expect(bar).toHaveAttribute("data-double", "true");
  await expect(crossedBars).toHaveCount(2);

  // Today says so, first of all, and the reservation leads to the way out
  await page.goto("/");
  const alarm = page.getByTestId("alert-row").first();
  await expect(alarm).toContainText("Alfama Terrace");
  await page.goto(`/reservations/${bookingId}`);
  await expect(page.getByTestId("clash-note")).toContainText("Alfama Terrace");
  await page.getByTestId("settle-clash").click();

  // both guests side by side, with who booked first; free places with what each one changes
  const clash = page.getByTestId("clash");
  await expect(clash).toContainText("Mateus");
  await expect(clash).toContainText(first.guest.split(" ")[0]!);
  const place = page.getByTestId("move-place").first();
  await expect(place.getByRole("radio")).toBeChecked();
  const there = (await place.locator("strong").innerText()).trim();
  await expect(page.getByTestId("move-effects")).toContainText(there);
  await page.getByTestId("move-go").click();

  // moved: nobody is booked twice any more, and the page says what the channel still shows
  const note = page.getByTestId("moved-note");
  await expect(note).toContainText("Alfama Terrace");
  await expect(note).toContainText("Booking.com");
  await expect(page.getByTestId("clash-note")).toHaveCount(0);
  expect(await doubles()).toEqual([]);

  // the message to the guest is written; a person reads it and sends it
  await page.getByTestId("tell-guest").click();
  await expect(page).toHaveURL(/\/inbox\?/);
  const body = page.getByTestId("guest-body");
  await expect(body).toHaveValue(/Mateus/);
  await page.getByTestId("send-guest").click();
  await expect(body).toHaveValue("");
  await page.goto(`/reservations/${bookingId}`);
  await expect(note).toHaveAttribute("data-told", "true");

  // the way back is not offered: the other guest has the old place now
  await expect(page.getByTestId("move-back")).toHaveCount(0);
  await page.goto(onCalendar);
  await expect(page.getByTestId("booking-bar").first()).toBeVisible();
  await expect(crossedBars).toHaveCount(0);
  // the calendar draws the rows on the screen, and the new place may be further down
  const { propertyId } = await get<{ propertyId: string }>(`/api/v1/reservations/${bookingId}`);
  await page.goto(`${onCalendar}&propertyId=${propertyId}`);
  await expect(bar).toBeVisible();

  // a stay moved while its old place stays free goes back with one press
  const chiado = await listing("Chiado Loft");
  const other = (await coming(chiado.id, 7))[0]!;
  const moved = await page.request.post(`/api/v1/reservations/${other.id}/move`, {
    data: { propertyId: chiado.id, roomTypeId: (await places(other.id))[0]!.roomTypeId },
  });
  expect(moved.status(), await moved.text()).toBe(200);
  await page.goto(`/reservations/${other.id}`);
  await expect(note).toContainText("Chiado Loft");
  await page.getByTestId("move-back").click();
  await page.getByTestId("move-back-confirm").click();
  await expect(note).toHaveCount(0);
});

test("a house sold whole and by the room: one closes the other", async ({ page }) => {
  test.setTimeout(180_000);
  await openSample(page, "casa");
  const { get, coming, listing, left, doubles } = api(page);
  const casa = await listing("Casa do Largo Guesthouse");
  const type = (title: string) => casa.roomTypes.find((r) => r.title === title)!;
  const [house, double, twin] = [type("The whole house"), type("Double room"), type("Twin room")];
  expect(house.madeOf.map((p) => p.units).reduce((a, b) => a + b, 0)).toBe(7);

  // the party that has the whole house has every room in it: nothing is left to sell twice
  const party = await coming(casa.id, 30);
  const detail = await Promise.all(
    party.map((r) =>
      get<{ id: string; arrival: string; rooms: { roomTypeId: string }[] }>(
        `/api/v1/reservations/${r.id}`,
      ),
    ),
  );
  const at = detail.findIndex((d) => d.rooms.some((r) => r.roomTypeId === house.id));
  const { arrival, departure } = party[at]!;
  const last = plus(departure, -1);
  for (const t of [double, twin])
    expect(Object.values(await left(casa.id, t.id, arrival, last)).every((n) => n === 0)).toBe(
      true,
    );
  expect(await doubles()).toEqual([]);

  // the calendar says why the rooms cannot be sold
  await page.goto(`/calendar?from=${plus(arrival, -2)}&days=14&view=strip`);
  await expect(page.getByTestId("taken-bar").first()).toBeVisible();

  // sold separately again: the rooms open, and the party still holds the house
  await page.goto("/properties/combined");
  const row = page.getByTestId("combination");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("The whole house");
  await row.getByRole("link", { name: "Change" }).click();
  await page.getByTestId("combine-apart").click();
  await page.getByTestId("combine-apart-confirm").click();
  await expect(page).toHaveURL(/\/properties\/combined$/);
  await expect(row).toHaveCount(0);
  expect(Object.values(await left(casa.id, double.id, arrival, last)).some((n) => n > 0)).toBe(
    true,
  );

  // and combined again: the form says what will change before anything does
  await page.getByTestId("combine-new").click();
  await page.getByTestId("combine-whole").selectOption(house.id);
  const part = (id: string) =>
    page.locator(`[data-testid="combine-part"][data-room-type-id="${id}"]`);
  const effects = page.getByTestId("combine-effects");
  for (const [t, units] of [
    [double, 4],
    [twin, 2],
  ] as const) {
    await part(t.id).getByRole("checkbox").check();
    await part(t.id).getByRole("spinbutton").fill(String(units));
  }
  await expect(effects).toHaveAttribute("aria-busy", "false");
  await expect(effects.getByRole("listitem").first()).toBeVisible();
  expect(Object.values(await left(casa.id, double.id, arrival, last)).some((n) => n > 0)).toBe(
    true,
  );
  await page.getByTestId("combine-go").click();
  await expect(page).toHaveURL(/\/properties\/combined$/);
  await expect(row).toHaveCount(1);
  expect(Object.values(await left(casa.id, double.id, arrival, last)).every((n) => n === 0)).toBe(
    true,
  );
});
