import { evaluate, isPermission, SYSTEM_ROLES, type Permission, type SystemRole } from "@pms/authz";
import {
  NOTICE_KINDS,
  noticePath,
  rightFor,
  TOPIC_RIGHTS,
  type Notice,
  type NoticeFacts,
  type NoticeKind,
} from "@pms/core";
import { describe, expect, it } from "vitest";
import { opens, PAGE_NEEDS } from "@/app/(console)/nav";
import type { MyRights } from "./my-rights";

/**
 * Where a notice leads (spec 09 §9.11, NOTIFY-6). Whoever is told something can open the page it
 * leads to: a notification that ends on "nothing here for you" is worse than none.
 */
const ORG = "org";
const rights = (role: SystemRole): MyRights => {
  const may =
    (own: boolean) =>
    (permission: Permission): boolean => {
      const d = evaluate({
        grants: [{ role, scope: { kind: "organization", id: ORG } }],
        permission,
        target: { kind: "organization", id: ORG },
        graph: { orgId: ORG, groupProperties: new Map() },
      });
      return d.allow && (own || !d.rowFilter);
    };
  return { may: may(false), mayOwn: may(true) };
};
const permission = (name: string): Permission => {
  if (!isPermission(name)) throw new Error(`${name} is no permission`);
  return name;
};
const TEAM = SYSTEM_ROLES.filter((r) => r !== "owner");
/** Their work: a clean or a repair is given to them, and "My day" shows it. */
const works = (r: MyRights): boolean =>
  r.mayOwn("turnover:update") || r.mayOwn("maintenance:update");

/** Every kind, with each fact that changes where it leads. */
const clean = { date: "2027-01-08", from: "11:00", to: "15:00" };
const FACTS: NoticeFacts[] = [
  {},
  { bookingId: "b1" },
  { threadId: "t1" },
  { statementId: "s1" },
  { clean },
  { why: "place" },
  { why: "channel" },
  { bookingId: null, from: "2027-01-12" },
];
const every = (Object.keys(NOTICE_KINDS) as NoticeKind[]).flatMap((kind) =>
  FACTS.map((facts): Notice => ({ kind, facts, subjectId: "x1" })),
);
/** The page of the menu an address belongs to: "/reservations/b1" to "/reservations". */
const pageOf = (path: string): string => {
  const at = new URL(path, "https://app.example.com").pathname;
  const above = Object.keys(PAGE_NEEDS)
    .filter((p) => p !== "/" && (at === p || at.startsWith(`${p}/`)))
    .sort((a, b) => b.length - a.length);
  return above[0] ?? at;
};

describe("a notice", () => {
  it("is told to whoever holds a right that exists", () => {
    for (const right of Object.values(TOPIC_RIGHTS))
      if (right !== null) expect(isPermission(right), right).toBe(true);
    for (const kind of Object.keys(NOTICE_KINDS) as NoticeKind[]) {
      const right = rightFor(kind);
      if (right !== null) expect(isPermission(right), right).toBe(true);
    }
  });

  it.each(TEAM)("leads %s to a page that opens for them", (role) => {
    const mine = rights(role);
    const wrong: string[] = [];
    let heard = 0;
    for (const n of every) {
      const right = rightFor(n.kind);
      if (right === null ? !works(mine) : !mine.may(permission(right))) continue;
      heard += 1;
      const path = noticePath(n, "p1", (name) => mine.may(permission(name)));
      const page = pageOf(path);
      const open = page === "/cleaner" ? works(mine) : page in PAGE_NEEDS && opens(page, mine);
      if (!open) wrong.push(`${n.kind} ${JSON.stringify(n.facts)}: ${path}`);
    }
    expect(wrong).toEqual([]);
    // somebody who only reads has nothing to do about any of it
    expect(heard > 0, role).toBe(role !== "viewer");
  });

  it("takes whoever cleans or repairs to their day, on the day it is about", () => {
    const { may } = rights("cleaner");
    const to = (kind: NoticeKind) =>
      noticePath({ kind, facts: { clean }, subjectId: "x1" }, "p1", (r) => may(permission(r)));
    expect(to("clean_given")).toBe("/cleaner?date=2027-01-08");
    expect(to("repair_given")).toBe("/cleaner");
  });
});
