import { expect, test } from "@playwright/test";
import { pickOption } from "./ui";

/**
 * M0 exit criterion (spec 15): sign up, create an org, invite a colleague with a
 * role; every action audited; the invitee lands in the console with that role. A cleaner
 * lands on their day, and no other page or address opens for them (spec 02 RBAC-10).
 */
test("sign up, invite a colleague, accept, and see it audited", async ({
  page,
  browser,
  request,
}) => {
  const stamp = Date.now().toString(36);
  const owner = { email: `ana-${stamp}@example.com`, password: "correct horse battery staple" };

  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Ana");
  await page.getByLabel("Email").fill(owner.email);
  await page.getByLabel("Password").fill(owner.password);
  await page.getByLabel("Organization name").fill("Coastal Stays");
  await page.getByLabel("Web address").fill(`coastal-${stamp}`);
  await page.getByLabel("Country", { exact: true }).selectOption("PT");
  await page.getByLabel("Currency", { exact: true }).selectOption("EUR");
  await page.getByRole("button", { name: "Start free" }).click();
  await expect(page.getByRole("heading", { name: /Welcome/ })).toBeVisible();

  // fifteen minutes later the access token has lapsed: the refresh token keeps the session,
  // and a second tab presenting the same, just-rotated refresh token stays signed in too
  const jar = await page.context().cookies();
  const oldRefresh = jar.find((c) => c.name === "pms_rt")!;
  await page.context().clearCookies({ name: "pms_at" });
  await page.goto("/reservations");
  await expect(page).toHaveURL(/\/reservations$/);
  await page.context().clearCookies({ name: "pms_at" });
  await page.context().addCookies([oldRefresh]);
  await page.goto("/calendar");
  await expect(page).toHaveURL(/\/calendar$/);

  // invite a colleague as property_manager
  const invite = async (email: string, role: string) => {
    await page.goto("/settings/members");
    await page.getByLabel("Email").fill(email);
    await pickOption(page, { label: "Role" }, { value: role });
    await page.getByRole("button", { name: "Invite a colleague" }).click();
    await expect(page.locator(".alert")).toContainText(email);
  };
  await invite(`bob-${stamp}@example.com`, "property_manager");

  // the audit log shows the invitation and verifies
  await page.goto("/settings/audit");
  await expect(page.getByText(/chain intact/)).toBeVisible();
  await expect(page.locator("code", { hasText: "member:invite" }).first()).toBeVisible();

  // the token comes from the test-only hook: the console mailer only logs it
  const accept = async (email: string, name: string) => {
    const invites = await request.get("/api/v1/test/last-invitation", { params: { email } });
    test.skip(invites.status() === 404, "test hook disabled");
    const { orgId, token } = (await invites.json()) as { orgId: string; token: string };
    const ctx = await browser.newContext();
    const their = await ctx.newPage();
    await their.goto(`/invite/${orgId}/${token}`);
    await their.getByLabel("Your name").fill(name);
    await their.getByLabel(/Choose a password/).fill("another strong password!");
    await their.getByRole("button", { name: "Accept invitation" }).click();
    return their;
  };
  const bob = await accept(`bob-${stamp}@example.com`, "Bob");
  await expect(bob.getByRole("heading", { name: /Welcome/ })).toBeVisible();
  // property_manager has no audit:read: the page must deny, not leak
  const res = await bob.goto("/settings/audit");
  expect(res?.status()).toBe(403);
  await expect(bob.getByTestId("nav-inbox")).toBeVisible();
  await bob.context().close();

  // a cleaner's day opens by itself, and the bookings, the guests and the homes stay closed
  await invite(`cara-${stamp}@example.com`, "cleaner");
  const cara = await accept(`cara-${stamp}@example.com`, "Cara");
  await expect(cara).toHaveURL(/\/cleaner$/);
  for (const path of [
    ...["/reservations", "/reservations/guests", "/properties", "/maintenance", "/calendar"],
    ...["/api/v1/reservations", "/api/v1/guests", "/api/v1/properties", "/api/v1/today"],
  ])
    expect((await cara.goto(path))?.status(), path).toBe(403);
  await cara.context().close();
});

test("cross-tenant: a user cannot act inside an organization they hold no grant in", async ({
  page,
  baseURL,
}) => {
  const a = await signUp(page.request, "a");
  const b = await signUp(page.request, "b"); // the page context now holds B's session cookies
  expect(a.orgId).not.toBe(b.orgId);
  await page.context().addCookies([{ name: "pms_org", value: a.orgId, url: baseURL! }]);
  const res = await page.goto("/settings/members");
  expect(res?.status()).toBe(403);
  await expect(page.getByRole("heading", { name: /have access to this page/ })).toBeVisible();
});

async function signUp(
  request: import("@playwright/test").APIRequestContext,
  tag: string,
): Promise<{ orgId: string; userId: string }> {
  const stamp = Date.now().toString(36) + tag;
  const res = await request.post("/api/v1/auth/signup", {
    data: {
      email: `${tag}-${stamp}@example.com`,
      password: "correct horse battery staple",
      name: tag,
      organizationName: tag,
      slug: `org-${stamp}`,
      country: "PT",
      currency: "EUR",
    },
  });
  expect(res.status()).toBe(201);
  return (await res.json()) as { orgId: string; userId: string };
}
