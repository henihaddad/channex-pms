import { expect, type Locator, type Page } from "@playwright/test";

/**
 * Helpers for the kit's controls (ADR-0011). A Select is the native element,
 * so Playwright's `selectOption` drives it; a DateInput is a native date input
 * under `data-testid="date-<name>"` that takes an ISO value. Both keep the
 * signatures the specs were written against, so a change of control never
 * rewrites a test.
 */
export async function pickOption(
  page: Page,
  target: { label?: string | RegExp; testId?: string; locator?: Locator },
  option: { value?: string; label?: string | RegExp; index?: number },
): Promise<void> {
  // the test id or locator may name the select itself or a wrapper around it
  const selfOrInner = "xpath=self::select | .//select";
  const select = target.locator
    ? target.locator.locator(selfOrInner).first()
    : target.testId
      ? page.getByTestId(target.testId).locator(selfOrInner).first()
      : page.getByRole("main").getByRole("combobox", {
          name: typeof target.label === "string" ? new RegExp(target.label, "i") : target.label,
        });
  await expect(select).toBeVisible();
  if (option.value !== undefined) {
    await select.selectOption({ value: option.value });
    return;
  }
  if (option.index !== undefined) {
    await select.selectOption({ index: option.index });
    return;
  }
  const label = option.label;
  if (typeof label === "string") {
    await select.selectOption({ label });
    return;
  }
  // a regular expression: find the first matching option's value and select it
  const options = select.locator("option");
  const n = await options.count();
  for (let i = 0; i < n; i++) {
    const text = (await options.nth(i).textContent()) ?? "";
    if (label && label.test(text)) {
      await select.selectOption({ index: i });
      return;
    }
  }
  throw new Error(`no option matching ${String(label)}`);
}

/** Set an ISO date (YYYY-MM-DD) on a DateInput. */
export async function fillDate(scope: Page | Locator, name: string, iso: string): Promise<void> {
  const input = scope.getByTestId(`date-${name}`);
  await expect(input).toBeVisible();
  await input.fill(iso.slice(0, 10));
  await expect(input).toHaveValue(iso.slice(0, 10));
}

/** Two small pictures that a browser can really decode: photos are made smaller before they go. */
const PICTURES = {
  bed:
    "/9j/4AAQSkZJRgABAQAAAAAAAAD/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZG" +
    "NywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09P" +
    "T09PT09PT09PT09PT09PT09PT09PT09PT0//wAARCAASABgDASIAAhEBAxEB/8QAFgABAQEAAAAAAAAAAAAAAAAA" +
    "AAUG/8QAIRAAAgIBBAIDAAAAAAAAAAAAAAMBAhEEBRITFDFBVJP/xAAYAQACAwAAAAAAAAAAAAAAAAAAAQIDBP/E" +
    "ABcRAQEBAQAAAAAAAAAAAAAAAAABEQL/2gAMAwEAAhEDEQA/ALAJG/Ja3o6lXvjlnjWZx6JHh6r6zvzku1hnOxrg" +
    "QtjQ5WsvZqWUjrmM2rMfMAcRsxdAAEAAA//Z",
  bath:
    "/9j/4AAQSkZJRgABAQAAAAAAAAD/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZG" +
    "NywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09P" +
    "T09PT09PT09PT09PT09PT09PT09PT09PT0//wAARCAASABgDASIAAhEBAxEB/8QAGAABAAMBAAAAAAAAAAAAAAAA" +
    "AAIDBAb/xAAdEAADAAICAwAAAAAAAAAAAAAAAQIDERJRBDFh/8QAFgEBAQEAAAAAAAAAAAAAAAAAAAEC/8QAFREB" +
    "AQAAAAAAAAAAAAAAAAAAAAH/2gAMAwEAAhEDEQA/AO8L14tOdukn0US9Un0zcs+Nzvkl8NVmMLTTaftAlkrnkquw" +
    "VEQAAAAH/9k=",
};
export const photo = (of: keyof typeof PICTURES) => ({
  name: `${of}.jpg`,
  mimeType: "image/jpeg",
  buffer: Buffer.from(PICTURES[of], "base64"),
});
