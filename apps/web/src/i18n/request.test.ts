import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Locale } from "./request";

/** What the browser sends along. */
const sent = vi.hoisted(() => ({ cookie: undefined as string | undefined, accept: "" }));
vi.mock("next/headers", () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) =>
        name === "pms_locale" && sent.cookie ? { value: sent.cookie } : undefined,
    }),
  headers: () => Promise.resolve(new Headers({ "accept-language": sent.accept })),
}));
vi.mock("next-intl/server", () => ({ getRequestConfig: <F>(config: F): F => config }));
const { default: texts, resolveLocale } = (await import("./request")) as unknown as {
  default: (o: { locale?: string }) => Promise<{
    locale: Locale;
    messages: { members: { roles: { cleaner: string } } };
  }>;
  resolveLocale: () => Promise<Locale>;
};

describe("the language of a page", () => {
  beforeEach(() => void Object.assign(sent, { cookie: undefined, accept: "" }));

  it("is the one picked here, then one the browser asks for and the console has, then English", async () => {
    expect(await resolveLocale()).toBe("en");
    sent.accept = "pt-PT, ar;q=0.8, fr;q=0.5";
    expect(await resolveLocale()).toBe("ar");
    sent.cookie = "fr";
    expect(await resolveLocale()).toBe("fr");
    sent.cookie = "xx";
    expect(await resolveLocale()).toBe("ar");
  });

  it("a text for somebody else is in their language, not in that of whoever writes to them", async () => {
    sent.cookie = "fr";
    const [mine, theirs] = [await texts({}), await texts({ locale: "ar" })];
    expect([mine.locale, theirs.locale]).toEqual(["fr", "ar"]);
    expect(theirs.messages.members.roles.cleaner).not.toBe(mine.messages.members.roles.cleaner);
    // a language we have not got is no language: then it is the reader's
    expect((await texts({ locale: "xx" })).locale).toBe("fr");
  });
});
