import { expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";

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
