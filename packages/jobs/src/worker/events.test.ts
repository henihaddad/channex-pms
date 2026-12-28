import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { QUEUES } from "@pms/runtime";
import { describe, expect, it } from "vitest";
import { byCharacter } from "@pms/core";
import { routeEvent } from "./route.js";

/**
 * An event nobody takes is work that is never done, and no other test sees it: the end-to-end hook
 * hands events out by itself. Until December 2026 owner payouts were asked for in that way and never
 * carried out. This reads the source, because an event's type is only a string.
 */
const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const SOURCES = ["packages/jobs/src", "packages/db/src", "packages/core/src", "apps/web/src"];

const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.tsx?$/.test(name) && !/\.test\.ts$|\.fixtures\.ts$/.test(name) ? [path] : [];
  });

/** Every `type: "a.b"` that stands next to a dedupe key: that is what an outbox event looks like. */
function eventTypes(): string[] {
  const found = new Set<string>();
  for (const path of SOURCES.flatMap((d) => files(join(ROOT, d)))) {
    const text = readFileSync(path, "utf8");
    if (!text.includes("dedupeKey")) continue;
    for (const m of text.matchAll(/\btype: "([a-z_]+\.[a-z_.]+)"/g))
      if (text.slice(m.index, m.index + 700).includes("dedupeKey")) found.add(m[1]!);
  }
  return [...found].sort(byCharacter);
}

const runtime = readFileSync(new URL("./runtime.ts", import.meta.url), "utf8");

/** Queues whose processor treats everything that lands there alike. */
const ANY = new Set<string>([QUEUES.ariPush, QUEUES.webhookIngest, QUEUES.notifyDeliver]);

describe("events of the outbox", () => {
  it("finds what the application writes", () => {
    expect(eventTypes()).toEqual(
      expect.arrayContaining([
        "ari.changed",
        "booking.extra_agreed",
        "booking.revision_applied",
        "message.deliver",
        "payout.execute",
        "webhook.received",
      ]),
    );
  });

  it.each(eventTypes())("%s is taken by somebody", (type) => {
    const { queue } = routeEvent(type);
    if (ANY.has(queue)) return;
    expect(runtime).toContain(`"${type}"`);
  });
});
