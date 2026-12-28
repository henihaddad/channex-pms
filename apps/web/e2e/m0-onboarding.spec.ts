import { expect, test } from "@playwright/test";
import { pickOption, readLog } from "./ui";

/**
 * M0 exit criterion (spec 15): sign up, create an org, invite a colleague with a
 * role; every action audited; the invitee lands in the console with that role.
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
  await page.goto("/settings/members");
  await page.getByLabel("Email").fill(`bob-${stamp}@example.com`);
  await pickOption(page, { label: "Role" }, { value: "property_manager" });
  await page.getByRole("button", { name: "Send the invitation" }).click();
  await expect(page.locator(".alert")).toContainText(`bob-${stamp}@example.com`);

  // the audit log shows the invitation and verifies
  await readLog(page, "member:invite");

  // fetch the invitation token through the test-only hook (console mailer logs it); use the API to read pending invites
  const invites = await request.get("/api/v1/test/last-invitation", {
    params: { email: `bob-${stamp}@example.com` },
  });
  test.skip(invites.status() === 404, "test hook disabled");
  const { orgId, token } = (await invites.json()) as { orgId: string; token: string };

  const ctx = await browser.newContext();
  const bob = await ctx.newPage();
  await bob.goto(`/invite/${orgId}/${token}`);
  await bob.getByLabel("Your name").fill("Bob");
  await bob.getByLabel(/Choose a password/).fill("another strong password!");
  await bob.getByRole("button", { name: "Join the team" }).click();
  await expect(bob.getByRole("heading", { name: /Welcome/ })).toBeVisible();
  // property_manager has no audit:read: the page must deny, not leak
  const res = await bob.goto("/settings/audit");
  expect(res?.status()).toBe(403);
  await ctx.close();

  // on another device Bob asks for a link instead of typing the password
  const elsewhere = await browser.newContext();
  const phone = await elsewhere.newPage();
  await phone.goto("/login?link=1");
  await phone.getByLabel("Email").fill(`bob-${stamp}@example.com`);
  await phone.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(phone.locator(".alert")).toContainText("a sign-in link is on its way");
  const letter = await request.get("/api/v1/test/last-mail", {
    params: { template: "magic_link", to: `bob-${stamp}@example.com` },
  });
  const { mail } = (await letter.json()) as { mail: { params: { token: string } } };
  const link = `/api/v1/auth/magic?token=${mail.params.token}&from=login`;
  await phone.goto(link);
  await expect(phone.getByRole("heading", { name: /Welcome/ })).toBeVisible();
  // it works once; after that it leads to the page that sends another one
  await phone.goto(link);
  await expect(phone).toHaveURL(/\/login\?link=1/);
  await expect(phone.locator(".alert")).toContainText("has been used or has expired");
  await expect(phone.getByRole("button", { name: "Email me a sign-in link" })).toBeVisible();
  await elsewhere.close();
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
  await expect(page.getByRole("heading", { name: /nothing here for you/ })).toBeVisible();
  // the frame around it stays, and its main part is the only one (spec 13 §13.8)
  await expect(page.getByRole("main")).toHaveCount(1);
  // the way back to where they do belong
  await page.getByRole("button", { name: "Open b" }).click();
  await expect(page.getByRole("heading", { name: /Welcome/ })).toBeVisible();
});

test("an address that was cut off, or typed by hand, is not found and never an error", async ({
  page,
}) => {
  await signUp(page.request, "c");
  const cut = "01a2becd-b9e8";
  for (const at of [
    `/properties/${cut}`,
    `/reservations/${cut}`,
    `/channels/${cut}`,
    `/owners/statements/${cut}`,
    `/inbox?thread=${cut}`,
    `/reports?property=${cut}`,
  ])
    expect([at, (await page.goto(at))?.status()]).toEqual([at, 404]);
  // a guest reads what to do, and is not sent to the console's sign-in
  for (const at of [
    `/book/${cut}`,
    `/book?org=${cut}`,
    `/book/${cut}/checkout/${cut}`,
    "/book/confirmed/01a2becd-b9e8-7283-b136-204da502d534",
  ]) {
    expect([at, (await page.goto(at))?.status()]).toEqual([at, 404]);
    await expect(page.getByRole("main")).toContainText("ask your host");
  }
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
