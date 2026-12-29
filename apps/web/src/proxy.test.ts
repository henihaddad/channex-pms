import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { LOCALES } from "./i18n/request";
import { APP_LOOKS } from "./lib/app-icons";
import { isPublicPath, proxy } from "./proxy";

/** Every page under a folder of `app`, as the address a browser asks for; a `(group)` is not in it. */
const pages = (group: string): string[] =>
  readdirSync(fileURLToPath(new URL(`./app/${group}`, import.meta.url)), {
    recursive: true,
    encoding: "utf8",
  })
    .filter((f) => f === "page.tsx" || f.endsWith("/page.tsx"))
    .map((f) => `${group.startsWith("(") ? "" : `/${group}`}/${f.replace(/\/?page\.tsx$/, "")}`)
    // a parameter stands for any value
    .map((f) => f.replace(/\[[^\]]+\]/g, "some-value"));

describe("which pages open without a session", () => {
  it("lets a guest open every page of the booking site and of their stay", () => {
    const guest = [...pages("(book)"), ...pages("(guest)")];
    expect(guest).toContain("/book/some-value/checkout/some-value");
    expect(guest).toContain("/pay/some-value");
    for (const path of guest) expect(isPublicPath(path), path).toBe(true);
  });

  it("leaves the machine's own addresses alone", () => {
    for (const path of [
      "/api/v1/properties",
      "/webhooks/channex/abc",
      "/.well-known/oauth-authorization-server",
      "/oauth/token",
      "/widget.js",
      "/favicon.ico",
      "/icon.svg",
      "/icon-192.png",
      "/sw.js",
      "/push-sw.js",
      "/app.webmanifest",
      "/cleaner.fr.webmanifest",
    ]) {
      expect(isPublicPath(path), path).toBe(true);
    }
    // asks who is there before anything is granted
    expect(isPublicPath("/oauth/authorize")).toBe(false);
  });

  it("has every file the apps on a Home Screen name, and lets a browser fetch them", () => {
    const file = (name: string) => fileURLToPath(new URL(`../public${name}`, import.meta.url));
    const manifests = readdirSync(file("/")).filter((f) => f.endsWith(".webmanifest"));
    expect(manifests).toEqual([
      "app.webmanifest",
      ...LOCALES.map((l) => `cleaner.${l}.webmanifest`).sort(),
    ]);
    for (const name of manifests) {
      const m = JSON.parse(readFileSync(file(`/${name}`), "utf8")) as {
        display: string;
        start_url: string;
        icons: Array<{ src: string }>;
      };
      // an iPhone shows notifications only for an app that opens on its own
      expect(m.display).toBe("standalone");
      expect(name.startsWith("cleaner") ? "/cleaner" : "/").toBe(m.start_url);
      // the one behind a link is made on asking, and looks the same
      expect(m).toMatchObject(APP_LOOKS);
      for (const { src } of m.icons) {
        expect(existsSync(file(src)), src).toBe(true);
        expect(isPublicPath(src), src).toBe(true);
      }
    }
  });

  it("asks for a session on every console, owner and operator page", () => {
    for (const path of [...pages("(console)"), ...pages("(owner)"), ...pages("ops")]) {
      expect(isPublicPath(path), path).toBe(false);
    }
  });
});

describe("a link of somebody's own (RBAC-13)", () => {
  const KEY = "k".repeat(32);
  /** What the page is told, by the header Next hands on; or where the browser is sent. */
  const asked = (path: string, headers: Record<string, string> = {}) => {
    const res = proxy(new NextRequest(`https://pms.example${path}`, { headers }));
    return (
      res.headers.get("location") ?? { link: res.headers.get("x-middleware-request-x-pms-link") }
    );
  };

  it("opens with nothing but its key, on every page below it", () => {
    for (const below of ["", "/settings", "?date=2027-01-05", `/n/${KEY}`, "/app.webmanifest"])
      expect(asked(`/cleaner/${KEY}${below}`), below).toEqual({ link: KEY });
    // a key that lost a piece on its way is told so, and not asked for a password nobody has
    expect(asked("/cleaner/abc")).toEqual({ link: "abc" });
  });

  it("the phone page of an account still asks who is there", () => {
    for (const path of ["/cleaner", "/cleaner/settings", "/cleaners"])
      expect(asked(path), path).toBe(`https://pms.example/login?next=${encodeURIComponent(path)}`);
  });

  it("is told by the address alone: a request cannot say so itself", () => {
    const cookie = "pms_at=x; pms_rt=y";
    expect(asked("/cleaner", { "x-pms-link": KEY, cookie })).toEqual({ link: null });
    expect(asked(`/cleaner/${KEY}`, { "x-pms-link": "other", cookie })).toEqual({ link: KEY });
  });
});
