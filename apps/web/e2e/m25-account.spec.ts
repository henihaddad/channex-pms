import { createHmac } from "node:crypto";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { invite, newHost, PASSWORD } from "./team";

/** Somebody's own account: the password, the second step and the devices (spec 02 §2.6, §2.6a). */

const NEXT = "a longer password than before";

/** What an authenticator app makes of the key, now (RFC 6238). */
function codeFrom(key: string): string {
  const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [...key.replace(/\s/g, "")]
    .map((c) => letters.indexOf(c).toString(2).padStart(5, "0"))
    .join("");
  const secret = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const mac = createHmac("sha1", secret).update(counter).digest();
  const at = mac[19]! & 15;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}
/** Six digits that are not the right ones. */
const wrong = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, "0");

async function signIn(page: Page, email: string, password: string): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

/** Another browser of theirs, signed in with the password. */
async function another(browser: Browser, email: string, password = PASSWORD): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await signIn(page, email, password);
  await expect(page.getByTestId("account-menu")).toBeVisible();
  return page;
}

/** What is left once the short pass of a page has run out: a quarter of an hour, here at once. */
async function laterOn(page: Page): Promise<void> {
  await page.context().clearCookies({ name: "pms_at" });
  await page.goto("/reservations");
}

async function lastMail(page: Page, to: string, template: string) {
  const r = await page.request.get(
    `/api/v1/test/last-mail?to=${encodeURIComponent(to)}&template=${template}`,
  );
  if (r.status() === 404) return null;
  return ((await r.json()) as { mail: { params: Record<string, string> } }).mail.params;
}

test("a new password takes the old one, and signs them out everywhere else", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const host = await newHost(page, "Account Co");
  const laptop = await another(browser, host.email);
  const phone = await another(browser, host.email);

  await page.goto("/");
  await page.getByTestId("account-menu").click();
  await page.getByTestId("account-link").click();
  await expect(page.getByTestId("device")).toHaveCount(3);
  await expect(page.locator('[data-testid="device"][data-here="true"]')).toHaveCount(1);

  // one device
  await page.getByTestId("sign-out-device").first().click();
  await expect(page.getByTestId("device")).toHaveCount(2);

  const form = page.getByTestId("password-form");
  await form.getByLabel("Your password now").fill("not the one I had");
  await form.getByLabel("New password").fill(NEXT);
  await page.getByTestId("save-password").click();
  await expect(form).toContainText("That is not your password.");
  await form.getByLabel("Your password now").fill(PASSWORD);
  await form.getByLabel("New password").fill(NEXT);
  await page.getByTestId("save-password").click();
  await expect(form.getByRole("status")).toContainText("Your new password works from now on.");
  await expect(page.getByTestId("device")).toHaveCount(1);
  expect(await lastMail(page, host.email, "account_notice")).toMatchObject({
    kind: "password_changed",
  });

  // both others come to the end of what they had, and this one goes on
  for (const old of [laptop, phone]) {
    await laterOn(old);
    await expect(old).toHaveURL(/\/login/);
    await old.context().close();
  }
  await laterOn(page);
  await expect(page).toHaveURL(/\/reservations/);
  await (await another(browser, host.email, NEXT)).context().close();
});

test("two-step sign-in asks for a code from the app, or for a recovery code", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const host = await newHost(page, "Two Step Co");
  await page.goto("/account");
  await page.getByTestId("two-step-off").getByLabel("Your password").fill(PASSWORD);
  await page.getByTestId("two-step-begin").click();
  const key = await page.getByTestId("two-step-key").innerText();
  const code = page.getByTestId("two-step-scan").getByLabel("The code that the app shows now");

  // a wrong one does not lose the key that was just scanned
  await code.fill(wrong(codeFrom(key)));
  await page.getByTestId("two-step-confirm").click();
  await expect(page.getByTestId("two-step-scan")).toContainText("That code is not right.");
  await expect(page.getByTestId("two-step-key")).toHaveText(key);
  await code.fill(codeFrom(key));
  await page.getByTestId("two-step-confirm").click();
  const codes = page.getByTestId("recovery-codes").locator("li");
  await expect(codes).toHaveCount(8);
  const recovery = await codes.allInnerTexts();
  expect(new Set(recovery).size).toBe(8);
  await page.getByTestId("codes-kept").click();
  await expect(page.getByTestId("two-step-on")).toContainText("8 recovery codes");
  expect(await lastMail(page, host.email, "account_notice")).toMatchObject({ kind: "two_step_on" });

  // the password alone opens nothing now, and a slip of the finger is no reason to start again
  const other = await (await browser.newContext()).newPage();
  await signIn(other, host.email, PASSWORD);
  await expect(other).toHaveURL(/\/totp/);
  await other.getByLabel("Code").fill(wrong(codeFrom(key)));
  await other.getByRole("button", { name: "Continue" }).click();
  await expect(other.getByText("That code didn't work.")).toBeVisible();
  await other.getByLabel("Code").fill(codeFrom(key));
  await other.getByRole("button", { name: "Continue" }).click();
  await expect(other.getByTestId("account-menu")).toBeVisible();
  await other.context().close();

  // without the phone: one recovery code, once
  const lost = await (await browser.newContext()).newPage();
  for (const works of [true, false]) {
    await signIn(lost, host.email, PASSWORD);
    await lost.getByRole("link", { name: "Lost your phone?" }).click();
    await lost.getByLabel("Recovery code").fill(recovery[0]!.toUpperCase());
    await lost.getByRole("button", { name: "Continue" }).click();
    if (works) {
      await expect(lost.getByTestId("account-menu")).toBeVisible();
      await lost.context().clearCookies();
    } else await expect(lost.getByText("That code didn't work.")).toBeVisible();
  }
  await lost.context().close();

  // the team page says who has it, and switching it off takes a code
  await page.goto("/settings/members");
  await expect(page.getByTestId("members")).toContainText("Two-step sign-in");
  await page.goto("/account");
  const on = page.getByTestId("two-step-on");
  await expect(on).toContainText("7 recovery codes");
  await on.getByLabel(/A code from the app/).fill(recovery[1]!);
  await page.getByTestId("two-step-switch-off").click();
  await expect(page.getByTestId("two-step-off")).toContainText("Two-step sign-in is off.");
});

test("a forgotten password is replaced through the mailbox", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const host = await newHost(page, "Forgot Co");
  const other = await (await browser.newContext()).newPage();
  await other.goto("/login");
  await other.getByRole("link", { name: "Forgot?" }).click();
  await other.getByLabel("Email").fill(host.email);
  await other.getByRole("button", { name: "Email me the link" }).click();
  await expect(other.getByText("If that address has an account")).toBeVisible();
  const mail = await lastMail(page, host.email, "new_password");
  // the address that the mail carries (`packages/runtime/src/mail/compose.ts`)
  const link = `/api/v1/auth/magic?token=${mail!.token!}&from=login`;

  // it leads to a new password, without the old one
  await other.goto(link);
  await expect(other).toHaveURL(/\/account$/);
  const form = other.getByTestId("password-form");
  await expect(form.getByLabel("Your password now")).toHaveCount(0);
  await form.getByLabel("New password").fill(NEXT);
  await other.getByTestId("save-password").click();
  await expect(form.getByRole("status")).toContainText("Your new password works from now on.");
  await other.context().close();
  await (await another(browser, host.email, NEXT)).context().close();

  // once: after that it leads to where the next one is asked for
  const late = await (await browser.newContext()).newPage();
  await late.goto(link);
  await expect(late).toHaveURL(/\/login\?link=1&error=invalid/);
  await late.context().close();
});

test("an invitation to somebody with an account opens nothing by itself", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const theirs = await (await browser.newContext()).newPage();
  const colleague = await newHost(theirs, "Their Own Co");
  const host = await newHost(page, "Inviting Co");
  const link = await invite(page, colleague.email, "viewer");

  // whoever finds the link in the mailbox is not signed in by it
  const stranger = await (await browser.newContext()).newPage();
  await stranger.goto(link);
  await expect(stranger.getByTestId("invitation")).toContainText(colleague.email);
  await expect(stranger.getByLabel(/password/i)).toHaveCount(0);
  await stranger.getByRole("button", { name: "Accept invitation" }).click();
  await expect(stranger).toHaveURL(/\/login\?joined=1/);
  await stranger.goto("/reservations");
  await expect(stranger).toHaveURL(/\/login/);

  // with their own password they are, and in the organization that they have joined
  await signIn(stranger, colleague.email, PASSWORD);
  await expect(stranger.getByTestId("org-name")).toHaveText(host.org);
  await stranger.goto(link);
  await expect(stranger.getByRole("heading")).toContainText("no longer valid");
  await stranger.context().close();
  await theirs.context().close();
});
