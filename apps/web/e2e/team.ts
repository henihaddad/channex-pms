import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { pickOption } from "./ui";

export const PASSWORD = "correct horse battery staple";

export interface Host {
  email: string;
  orgId: string;
  org: string;
  /** What the worker does, done now. */
  drain: () => Promise<void>;
}

/** A new organization, whose owner is signed in on this page. */
export async function newHost(page: Page, org: string): Promise<Host> {
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const slug = `${org.toLowerCase().replace(/[^a-z]+/g, "-")}-${stamp}`;
  const email = `${slug}@example.com`;
  const made = await page.request.post("/api/v1/auth/signup", {
    data: {
      email,
      password: PASSWORD,
      name: "Lena Host",
      organizationName: org,
      slug,
      country: "PT",
      currency: "EUR",
    },
  });
  expect(made.status(), await made.text()).toBe(201);
  const { orgId } = (await made.json()) as { orgId: string };
  const drain = async () => {
    const r = await page.request.post("/api/v1/test/drain", { data: { orgId } });
    test.skip(r.status() === 404, "test hooks disabled");
    expect(r.ok(), await r.text()).toBe(true);
  };
  await drain();
  return { email, orgId, org, drain };
}

export interface Home {
  id: string;
  roomTypes: { id: string; ratePlans: { id: string }[] }[];
}

/** One listing, made the way a host makes it. */
export async function oneHome(page: Page, host: Host, title: string): Promise<Home> {
  await page.goto("/properties/new");
  await page.getByLabel("Property name").fill(title);
  await page.getByTestId("create-property").click();
  await expect(page.getByTestId("property-state")).toBeVisible();
  await host.drain();
  const all = await page.request.get("/api/v1/properties/inventory");
  return ((await all.json()) as Home[])[0]!;
}

/** The link that an invitation brings to somebody's mailbox. */
export async function invite(page: Page, email: string, role: string): Promise<string> {
  await page.goto("/settings/members");
  await page.getByLabel("Email").fill(email);
  await pickOption(page, { label: "Role" }, { value: role });
  await page.getByRole("button", { name: "Invite a colleague" }).click();
  await expect(page.getByText(`Invitation sent to ${email}`)).toBeVisible();
  const mail = await page.request.get(
    `/api/v1/test/last-invitation?email=${encodeURIComponent(email)}`,
  );
  const { orgId, token } = (await mail.json()) as { orgId: string; token: string };
  return `/invite/${orgId}/${token}`;
}

/** Somebody new on the team, signed in on a browser of their own. */
export async function hire(
  page: Page,
  browser: Browser,
  role: string,
  name = "Teo Moura",
): Promise<{ context: BrowserContext; page: Page; email: string }> {
  const email = `${role.replace("_", "-")}-${Math.random().toString(36).slice(2, 9)}@example.com`;
  const link = await invite(page, email, role);
  const context = await browser.newContext();
  const theirs = await context.newPage();
  await theirs.goto(link);
  await theirs.getByLabel("Your name").fill(name);
  await theirs.getByLabel(/Choose a password/).fill(PASSWORD);
  await theirs.getByRole("button", { name: "Accept invitation" }).click();
  await expect(theirs).not.toHaveURL(/\/invite\//);
  return { context, page: theirs, email };
}
