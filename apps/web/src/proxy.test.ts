import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { LOCALES } from "./i18n/request";
import { isPublicPath } from "./proxy";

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
