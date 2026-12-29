import { expect, test } from "@playwright/test";
import { withPhone } from "./push";
import {
  answersAlone,
  bookAlfama,
  hydrated,
  idOfAlfama,
  lisbonDay,
  samplePlaces,
  signUp,
  writes,
} from "./sample";

/**
 * Phones of people whose place answers by itself (spec 09 NOTIFY-10, NOTIFY-11): quiet for what
 * goes out in time, ringing for what is left to them, and discreet where others can see them.
 */
// the small headless browser refuses every notification
test.use({ channel: "chromium" });

test("phones are quiet for what a place answers by itself, and ring for what it leaves to people", async ({
  page,
  context,
  request,
  baseURL,
}) => {
  test.setTimeout(420_000);
  const slug = `quiet-${Date.now().toString(36)}`;
  const phone = await withPhone(context, request, new URL(baseURL!).origin, slug);
  const orgId = await signUp(page, "Maya", slug);
  test.skip(!(await samplePlaces(request, orgId)), "test hooks disabled");
  const guests = {
    "Ana Weber": await bookAlfama(page, "Ana Weber", lisbonDay(10), lisbonDay(12)),
    "Bruno Costa": await bookAlfama(page, "Bruno Costa", lisbonDay(14), lisbonDay(16)),
    "Clara Vidal": await bookAlfama(page, "Clara Vidal", lisbonDay(18), lisbonDay(20)),
  };
  const propertyId = await idOfAlfama(page);
  let heard = 0;
  /** A guest writes while Maya is away; what her phone shows of it. */
  const rings = async (guestName: keyof typeof guests, body: string): Promise<string[]> => {
    await page.goto("about:blank");
    const localBookingId = guests[guestName];
    await writes(request, orgId, { propertyId, localBookingId, guestName, body });
    const r = await request.post("/api/v1/test/drain", {
      data: { orgId, noticesNow: true },
      timeout: 120_000,
    });
    expect(r.ok()).toBe(true);
    const all = (await phone.received()).map(
      (m) => `${m.notification.title}: ${m.notification.body}`,
    );
    return all.slice(heard, (heard = all.length));
  };

  await page.goto("/settings/notifications");
  const device = page.getByTestId("this-device");
  await device.getByTestId("device-turn-on").click();
  await expect(device).toHaveAttribute("data-state", "on");
  await expect.poll(async () => (heard = (await phone.received()).length)).toBe(1);
  // nothing is answered by itself yet, so there is nothing to choose about that
  const every = page.getByTestId("every-message");
  await expect(page.getByTestId("notice-messages-push")).toBeChecked();
  await expect(every).toHaveCount(0);
  await answersAlone(page, "Alfama Loft");

  // the guide knows this one: the guest has it in five minutes, and nobody has to look
  const parking = "Is there parking near the flat?";
  expect(await rings("Ana Weber", parking)).toEqual([]);
  // and it does not know this one
  expect(await rings("Bruno Costa", "Is there a high chair?")).toEqual([
    "Bruno C. · Alfama Loft: Is there a high chair?",
  ]);
  const list = page.getByTestId("notices");
  await page.goto(`/n?org=${orgId}`);
  await expect(list).toContainText("Bruno C. · Alfama Loft");
  await expect(list).not.toContainText("Ana W.");

  // Maya wants to hear of every message, on a phone that lies on the reception desk
  await page.goto("/settings/notifications");
  const names = page.getByTestId("names-shown");
  await hydrated(every);
  await expect(every).not.toBeChecked();
  await every.check();
  await expect(names).toBeChecked();
  await names.uncheck({ force: true });
  await expect(async () => {
    await page.reload();
    await expect(every).toBeChecked({ timeout: 2_000 });
    await expect(names).not.toBeChecked({ timeout: 2_000 });
  }).toPass();
  // and may hear now of what Ana wrote a minute ago, too
  const said = await rings("Clara Vidal", parking);
  expect(said).not.toEqual([]);
  for (const line of said)
    expect(line).toMatch(
      /^A guest · Alfama Loft: Wrote a message\. The answer goes out by itself at \d\d:\d\d\.$/,
    );

  // the page itself says who it was, and what they asked
  await page.goto(`/n?org=${orgId}`);
  await expect(list).toContainText("Clara V. · Alfama Loft");
  await expect(list).toContainText(parking);
});
