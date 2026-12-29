import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LinkLanguage } from "@pms/core";

/** What the browser sends along, and the link somebody came by (null: one that opens nothing). */
const sent = vi.hoisted(() => ({
  cookie: undefined as string | undefined,
  accept: "",
  link: undefined as { locale: string } | null | undefined,
}));
vi.mock("next/headers", () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) =>
        name === "pms_locale" && sent.cookie ? { value: sent.cookie } : undefined,
    }),
  headers: () => Promise.resolve(new Headers({ "accept-language": sent.accept })),
}));
vi.mock("next-intl/server", () => ({ getRequestConfig: <F>(config: F): F => config }));
vi.mock("../server/link", () => ({
  cameByLink: () => Promise.resolve(sent.link !== undefined),
  currentLink: () => Promise.resolve(sent.link ?? null),
}));
const { default: texts, resolveLocale } = (await import("./request")) as unknown as {
  default: (o: { locale?: string }) => Promise<{
    locale: LinkLanguage;
    messages: { members: { roles: { cleaner: string } }; cleaner: { title: string } };
  }>;
  resolveLocale: () => Promise<LinkLanguage>;
};

describe("the language of a page", () => {
  beforeEach(() => void Object.assign(sent, { cookie: undefined, accept: "", link: undefined }));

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

  it("behind a link it is the one of the person it belongs to, whatever this browser was used for", async () => {
    Object.assign(sent, { cookie: "fr", link: { locale: "pt" } });
    expect(await resolveLocale()).toBe("pt");
    expect((await texts({})).messages.cleaner.title).toBe("O meu dia");
    // of an old link only the phone knows who holds it
    Object.assign(sent, { cookie: undefined, accept: "es-ES, en;q=0.5", link: null });
    expect(await resolveLocale()).toBe("es");
  });
});
