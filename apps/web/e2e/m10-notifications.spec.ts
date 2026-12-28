import { expect, test, type Locator, type Page } from "@playwright/test";
import { withPhone, type Phone } from "./push";
import {
  bookAlfama,
  hydrated,
  idOfAlfama,
  invite,
  join,
  linkOf,
  lisbonDay,
  main,
  pathOf,
  samplePlaces,
  signUp,
  writes,
} from "./sample";

/**
 * Notifications that arrive (spec 09 §9.11). A booking shows on the page somebody is at; a guest's
 * message reaches the phone of whoever is away, opens where the answer is written, and becomes a
 * mail when nobody looked. A cleaner hears of the work given to them and of nothing else.
 */
// the small headless browser refuses every notification
test.use({ channel: "chromium" });

/** A phone's header and the wide one each hold a bell: the one in sight. */
const bell = (page: Page): Locator => page.locator('[data-testid="bell"]:visible');
const openBell = async (page: Page): Promise<void> => {
  await hydrated(bell(page).locator("summary"));
  await bell(page).locator("summary").click();
  await expect(page.getByTestId("notices")).toBeVisible();
};
/** An open page looks at once, twice a minute, and when somebody comes back to it. */
const comesBack = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event("focus")));
/** Somebody is at this page, and the server knows. */
const atWork = async (page: Page, path: string): Promise<void> => {
  const said = page.waitForResponse((r) => r.url().endsWith("/api/v1/notices/look"));
  await page.goto(path);
  await said;
};
const titles = async (phone: Phone): Promise<string[]> =>
  (await phone.received()).map((m) => m.notification.title);

test("the office: on the page while at work, on the phone while away, and by mail", async ({
  page,
  context,
  request,
  baseURL,
}) => {
  test.setTimeout(420_000);
  const slug = `told-${Date.now().toString(36)}`;
  const phone = await withPhone(context, request, new URL(baseURL!).origin, slug);
  const orgId = await signUp(page, "Maya", slug);
  test.skip(!(await samplePlaces(request, orgId)), "test hooks disabled");
  /** The worker's minute; `now`: every push and mail that waits for its moment goes out. */
  const minute = async (now = false) => {
    const r = await request.post("/api/v1/test/drain", {
      data: { orgId, noticesNow: now },
      timeout: 120_000,
    });
    expect(r.ok()).toBe(true);
  };
  const propertyId = await idOfAlfama(page);

  // nothing yet: the bell says what will come, and offers this browser
  await expect(bell(page)).toHaveAttribute("data-unseen", "0");
  await openBell(page);
  await expect(page.getByTestId("notices-empty")).toBeVisible();
  await page.getByTestId("device-turn-on").click();
  await expect(page.getByTestId("device-on")).toBeVisible();
  await expect.poll(() => titles(phone)).toEqual(["It works"]);

  // somebody books while Maya is at work: it shows on the page, and the phone stays quiet
  await atWork(page, "/reservations");
  const booked = await request.post("/api/v1/test/booking", {
    data: {
      orgId,
      propertyId,
      guest: "Clara Vidal",
      nights: { [lisbonDay(60)]: 12_000, [lisbonDay(61)]: 12_000 },
    },
  });
  expect(booked.ok()).toBe(true);
  const { bookingId } = (await booked.json()) as { bookingId: string };
  await minute();
  const toast = page.getByTestId("notice-toast");
  await expect(async () => {
    await comesBack(page);
    await expect(toast).toContainText("New booking: Alfama Loft", { timeout: 3_000 });
  }).toPass();
  await expect(toast).toContainText("Clara V.");
  await expect(bell(page)).toHaveAttribute("data-unseen", "1");
  await minute(true);
  expect(await titles(phone)).toEqual(["It works"]);
  await openBell(page);
  await page.getByTestId("notice").filter({ hasText: "New booking" }).click();
  await expect(page).toHaveURL(new RegExp(`/reservations/${bookingId}`));
  await expect(bell(page)).toHaveAttribute("data-unseen", "0");

  // Maya picks another language in the header: the mail below comes in it as well
  await page.getByTestId("language-menu").locator("summary").click();
  await page.getByTestId("language-menu").getByRole("button", { name: "Français" }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "fr");

  // the app is closed when the guest writes: the phone gets it, sealed for this browser alone
  await page.goto("about:blank");
  await writes(request, orgId, {
    propertyId,
    localBookingId: bookingId,
    guestName: "Clara Vidal",
    body: "Is there a lift in the building?",
  });
  await minute(true);
  const message = (await phone.received()).at(-1)!;
  expect(message.notification.title).toBe("Clara V. · Alfama Loft");
  expect(message.notification.body).toBe("Is there a lift in the building?");
  expect(message.app_badge).toBe(1);
  // nobody looks at that either: a mail says the same, and leads to the same page
  const sent = await request.get(
    `/api/v1/test/last-mail?template=notices&to=${encodeURIComponent(`${slug}@example.com`)}`,
  );
  expect(sent.ok()).toBe(true);
  const { mail } = (await sent.json()) as { mail: { locale: string; params: { items: string } } };
  expect(mail.locale).toBe("fr");
  expect(JSON.parse(mail.params.items)).toEqual([
    {
      title: "Clara V. · Alfama Loft",
      text: "Is there a lift in the building?",
      url: message.notification.navigate,
    },
  ]);
  await phone.deliver(page, message);
  await atWork(page, "/properties");
  await expect
    .poll(() => phone.shown(page))
    .toEqual(["Clara V. · Alfama Loft: Is there a lift in the building?"]);
  await expect(bell(page)).toHaveAttribute("data-unseen", "1");

  // a tap leads to the conversation, and what was opened is not new any more
  await phone.tap(page);
  await expect(page).toHaveURL(/\/inbox\?.*thread=/);
  await expect(main(page).getByTestId("composer")).toBeVisible();
  await expect(bell(page)).toHaveAttribute("data-unseen", "0");
  await expect.poll(() => phone.shown(page)).toEqual([]);

  // the link under a mail leads to the whole list, wherever that stands
  await page.goto("about:blank");
  await writes(request, orgId, {
    propertyId,
    localBookingId: bookingId,
    guestName: "Clara Vidal",
    body: "We land at 23:40, is that too late?",
  });
  await minute(true);
  await page.goto(`/n?org=${orgId}`);
  await expect(page.getByTestId("notices")).toContainText("We land at 23:40");
  await expect(page).toHaveURL((u) => u.pathname === "/" && !u.searchParams.has("notices"));

  // what does not have to reach the phone is switched off, and stays off
  await page.goto("/settings/notifications");
  await expect(page.getByTestId("this-device")).toHaveAttribute("data-state", "on");
  await page.getByTestId("notice-messages-push").uncheck({ force: true });
  await page.getByTestId("quiet-on").check({ force: true });
  await page.getByTestId("quiet-from").selectOption("21:00");
  await expect(async () => {
    await page.reload();
    await expect(page.getByTestId("notice-messages-push")).not.toBeChecked({ timeout: 2_000 });
    await expect(page.getByTestId("quiet-from")).toHaveValue("21:00", { timeout: 2_000 });
  }).toPass();
  const before = (await phone.received()).length;
  await page.goto("about:blank");
  await writes(request, orgId, {
    propertyId,
    localBookingId: bookingId,
    guestName: "Clara Vidal",
    body: "And one more thing: towels?",
  });
  await minute(true);
  expect(await phone.received()).toHaveLength(before);

  // and this browser itself
  await page.goto("/settings/notifications");
  await expect(page.getByTestId("this-device")).toHaveAttribute("data-state", "on");
  await page.getByTestId("device-turn-off").click();
  await expect(page.getByTestId("this-device")).toHaveAttribute("data-state", "off");
  await page.reload();
  await expect(page.getByTestId("this-device")).toHaveAttribute("data-state", "off");

  // it can be put on a phone's home screen: the page names its files, and a visitor gets them
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute("href", "/app.webmanifest");
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute("href", /icon\.svg/);
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute(
    "href",
    /icon-apple\.png/,
  );
  for (const file of ["/app.webmanifest", "/icon-apple.png", "/push-sw.js"])
    expect((await request.get(file)).status(), file).toBe(200);
});

test("a cleaner: told of the work given to them, and of nothing else", async ({
  page,
  request,
  browser,
  baseURL,
}) => {
  test.setTimeout(420_000);
  const stamp = Date.now().toString(36);
  const orgId = await signUp(page, "Maya", `clean-${stamp}`);
  test.skip(!(await samplePlaces(request, orgId)), "test hooks disabled");
  const minute = async () => {
    const r = await request.post("/api/v1/test/drain", {
      data: { orgId, noticesNow: true },
      timeout: 120_000,
    });
    expect(r.ok()).toBe(true);
  };

  const mail = `rui-${stamp}@example.com`;
  await invite(page, mail, "cleaner");
  let phone!: Phone;
  const rui = await join(browser, await linkOf(request, mail), "Rui Tavares", null, async (ctx) => {
    phone = await withPhone(ctx, request, new URL(baseURL!).origin, `rui-${stamp}`);
  });
  await expect.poll(() => pathOf(rui.page)).toBe("/cleaner");
  await rui.page.getByTestId("device-turn-on").click();
  await expect(rui.page.getByTestId("device-on")).toBeVisible();
  await expect.poll(() => titles(phone)).toEqual(["It works"]);
  await rui.page.goto("about:blank");

  // a guest books: that is the office's news, not his
  const leaves = lisbonDay(3);
  await bookAlfama(page, "Ana Silva", lisbonDay(1), leaves);
  await minute();
  expect(await titles(phone)).toEqual(["It works"]);

  // the clean after them is given to him
  await page.goto(`/operations?date=${leaves}`);
  const card = main(page).locator(`[data-lane="${leaves}"] [data-task]`);
  await expect(card).toHaveCount(1);
  await hydrated(card.getByTestId("assignee"));
  await card.getByTestId("assignee").selectOption({ label: "Rui Tavares" });
  await expect(card).toHaveAttribute("data-state", "assigned");
  await minute();
  await expect.poll(() => titles(phone)).toEqual(["It works", "New clean: Alfama Loft"]);
  // and what Maya did herself is no news to her
  await page.reload();
  await expect(bell(page)).toHaveAttribute("data-unseen", "0");

  // the tap opens that day
  const { notification } = (await phone.received()).at(-1)!;
  await rui.page.goto(new URL(notification.navigate).pathname);
  await expect(rui.page.locator('input[type="date"]')).toHaveValue(leaves);
  await expect(rui.page.getByTestId("cleaner-task")).toContainText("Alfama Loft");

  // his settings: one line about his work, on the page his work is on
  await rui.page.goto("/settings/notifications");
  await expect.poll(() => pathOf(rui.page)).toBe("/cleaner/settings");
  const topics = rui.page.getByTestId("notice-topics").locator("[data-topic]");
  await expect(topics).toHaveCount(1);
  await expect(topics).toContainText("Your work");
  await rui.ctx.close();
});
