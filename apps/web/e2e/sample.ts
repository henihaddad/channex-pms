import {
  expect,
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from "@playwright/test";
import type { SystemRole } from "@pms/authz";
import { fillDate, pickOption } from "./ui";

/** The page itself, without the frame around it. */
export const main = (page: Page): Locator => page.locator("#main");

/** A new organization in Portugal, signed in. Returns its id. */
export async function signUp(page: Page, name: string, slug: string): Promise<string> {
  await page.goto("/signup");
  await page.getByLabel("Your name").fill(name);
  await page.getByLabel("Email").fill(`${slug}@example.com`);
  await page.getByLabel("Password").fill("correct horse battery staple");
  await page.getByLabel("Organization name").fill(`${name} Stays`);
  await page.getByLabel("Web address").fill(slug);
  await page.getByLabel("Country", { exact: true }).selectOption("PT");
  await page.getByLabel("Currency", { exact: true }).selectOption("EUR");
  await page.getByRole("button", { name: "Start free" }).click();
  await expect(page.getByRole("heading", { name: /Welcome/ })).toBeVisible();
  return (await page.context().cookies()).find((c) => c.name === "pms_org")?.value ?? "";
}

/** Ten provisioned places, one of them a guesthouse with numbered rooms. False when the hooks are off. */
export async function samplePlaces(request: APIRequestContext, orgId: string): Promise<boolean> {
  const timeout = 180_000;
  const places = await request.post("/api/v1/test/showcase", {
    data: { orgId, step: "places" },
    timeout,
  });
  if (places.status() === 404) return false;
  expect(places.status()).toBe(201);
  const drained = await request.post("/api/v1/test/drain", { data: { orgId }, timeout });
  expect(drained.ok()).toBe(true);
  return true;
}

/** Today in Lisbon plus some days, YYYY-MM-DD. */
export function lisbonDay(plus = 0): string {
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Lisbon",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  return new Date(Date.parse(`${today}T12:00:00Z`) + plus * 86_400_000).toISOString().slice(0, 10);
}

/** The element answers to clicks: React has taken over what the server drew. */
export async function hydrated(el: Locator): Promise<void> {
  await expect
    .poll(() => el.evaluate((n) => Object.keys(n).some((k) => k.startsWith("__reactProps"))))
    .toBe(true);
}

/** A direct booking at the sample's Alfama Loft. Returns its id. */
export async function bookAlfama(
  page: Page,
  guest: string,
  from: string,
  to: string,
): Promise<string> {
  await page.goto("/reservations/new");
  await pickOption(
    page,
    { locator: page.locator('select[name="propertyId"]') },
    { label: "Alfama Loft" },
  );
  await expect(page.locator('select[name="ratePlanId"] option:not([value=""])')).not.toHaveCount(0);
  await fillDate(page, "arrivalDate", from);
  await fillDate(page, "departureDate", to);
  await page.getByLabel("Full name").fill(guest);
  await page.getByTestId("create-booking").click();
  await expect(page.getByTestId("reservation-detail")).toBeVisible();
  return page.url().split("/reservations/")[1]!.split(/[?#]/)[0]!;
}

/** A guest's message, as it arrives from the channel. */
export async function writes(
  request: APIRequestContext,
  orgId: string,
  m: {
    propertyId: string;
    localBookingId: string;
    guestName: string;
    body: string;
    minutesAgo?: number;
    /** The place has answered by itself since yesterday (spec 09 ANS-1). */
    answering?: boolean;
  },
): Promise<void> {
  const r = await request.post("/api/v1/test/message", { data: m });
  expect(r.status()).toBe(201);
  await request.post("/api/v1/test/drain", { data: { orgId } });
}

/** The place answers by itself what its guide says, by the switch a host presses. Returns its row. */
export async function answersAlone(page: Page, place: string): Promise<Locator> {
  await page.goto("/inbox/automation/answers");
  const row = main(page).getByTestId("answer-property").filter({ hasText: place });
  await hydrated(row);
  await row.locator("summary").click();
  await row.getByTestId("auto-answer").check({ force: true });
  // it counts from the moment it is saved, and the switch shows it before that
  await expect(async () => {
    await page.reload();
    await expect(row).toHaveAttribute("data-on", "1", { timeout: 2_000 });
  }).toPass();
  await hydrated(row);
  await row.locator("summary").click();
  return row;
}

export async function openThread(page: Page, guest: string): Promise<void> {
  await page.goto("/inbox?view=all");
  await page.getByTestId("thread-row").filter({ hasText: guest }).click();
  await page.waitForURL(/thread=/);
  await expect(main(page).getByTestId("composer")).toBeVisible();
  await hydrated(main(page).getByTestId("mode-note"));
}

/** The id of one of the sample's places, by its name. */
export async function idOf(page: Page, place: string): Promise<string> {
  await page.goto("/properties");
  const link = main(page).getByRole("link", { name: place }).first();
  return (await link.getAttribute("href"))!.split("/properties/")[1]!.split(/[?#/]/)[0]!;
}
export const idOfAlfama = (page: Page): Promise<string> => idOf(page, "Alfama Loft");

export const pathOf = (page: Page): string => new URL(page.url()).pathname;

/** The office invites somebody to the team. */
export async function invite(page: Page, email: string, role: SystemRole): Promise<void> {
  await page.goto("/settings/members");
  await hydrated(page.getByTestId("invite-form"));
  await page.getByLabel("Email").fill(email);
  await pickOption(
    page,
    { locator: page.getByTestId("invite-form").locator('select[name="roleKey"]') },
    { value: role },
  );
  await page.getByRole("button", { name: "Send the invitation" }).click();
  await expect(page.getByTestId("invite-form").getByRole("status")).toContainText(email);
}

/** The link in the mail an invited person got last. */
export async function linkOf(request: APIRequestContext, email: string): Promise<string> {
  const r = await request.get("/api/v1/test/last-invitation", { params: { email } });
  const { orgId, token } = (await r.json()) as { orgId: string; token: string };
  return `/invite/${orgId}/${token}`;
}

/** Somebody new follows the link in their mail, in a browser of their own. */
export async function join(
  browser: Browser,
  link: string,
  name: string,
  password: string | null,
  prepare?: (ctx: BrowserContext) => Promise<void>,
): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext();
  await prepare?.(ctx);
  const page = await ctx.newPage();
  await page.goto(link);
  await page.getByLabel("Your name").fill(name);
  if (password) await page.getByLabel(/password/i).fill(password);
  await page.getByRole("button", { name: "Join the team" }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/invite"));
  return { ctx, page };
}
