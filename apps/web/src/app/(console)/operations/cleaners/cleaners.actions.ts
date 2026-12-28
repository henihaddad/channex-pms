"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { CLEANER_LANGUAGES } from "@pms/core";
import {
  cleanersDesk,
  mailLink,
  newLink,
  removeCleaner,
  saveCleaner,
  saveHome,
  type CleanerAnswer,
  type CleanersDesk,
} from "@/server/cleaning";
import { withPermission } from "@/server/with-permission";

const PAGE = "/operations/cleaners";
const uuid = z.string().uuid();
const text = (fd: FormData, name: string) => String(fd.get(name) ?? "");
const cleanerOf = (fd: FormData) => uuid.parse(fd.get("cleanerId"));
const cleaner = (fd: FormData) => ({ kind: "cleaner", id: text(fd, "cleanerId") });
const organization = { scope: "organization" as const, subject: cleaner };

/** Everybody who cleans, their links, and which home is whose (spec 08 §8.7a). */
export const loadCleaners = withPermission<[], CleanersDesk>(
  "turnover:assign",
  { scope: "organization", audit: false },
  (ctx) => cleanersDesk(ctx),
);

/** Adds somebody or changes them; says what is wrong with a number or an address, or goes back to the list. */
export const saveCleanerAction = withPermission<
  [(CleanerAnswer & { ok: false }) | null, FormData],
  (CleanerAnswer & { ok: false }) | null
>(
  "turnover:assign",
  {
    scope: "organization",
    subject: (_, fd) => ({ kind: "cleaner", id: text(fd, "cleanerId") || "new" }),
    auditInput: (_, fd) => ({ name: text(fd, "name"), homes: fd.getAll("home") }),
  },
  async (ctx, _, fd) => {
    const r = await saveCleaner(ctx, {
      id: text(fd, "cleanerId") ? cleanerOf(fd) : null,
      name: z.string().trim().min(1).max(80).parse(fd.get("name")),
      phone: text(fd, "phone"),
      email: text(fd, "email"),
      language: z.enum(CLEANER_LANGUAGES).parse(fd.get("language")),
      homes: fd.getAll("home").map(String),
      mail: fd.get("mail") === "on",
    });
    if (!r.ok) return r;
    revalidatePath("/operations", "layout");
    const done = text(fd, "cleanerId") ? "saved" : "added";
    const mailed = fd.get("mail") === "on" ? "&mailed=1" : "";
    ctx.goTo(`${PAGE}?done=${done}&who=${r.id}&n=${String(r.given)}${mailed}`);
    return null;
  },
);

export const mailLinkAction = withPermission<[FormData], void>(
  "turnover:assign",
  organization,
  async (ctx, fd) => {
    await mailLink(ctx, cleanerOf(fd));
    ctx.goTo(`${PAGE}?done=mailed&who=${cleanerOf(fd)}`);
  },
);

/** For a lost telephone: another address, and the old one stops working at once. */
export const newLinkAction = withPermission<[FormData], void>(
  "turnover:assign",
  organization,
  async (ctx, fd) => {
    await newLink(ctx, cleanerOf(fd));
    revalidatePath(PAGE);
    ctx.goTo(`${PAGE}?done=renewed&who=${cleanerOf(fd)}`);
  },
);

export const removeCleanerAction = withPermission<[FormData], void>(
  "turnover:assign",
  organization,
  async (ctx, fd) => {
    const freed = await removeCleaner(ctx, cleanerOf(fd));
    revalidatePath("/operations", "layout");
    ctx.goTo(`${PAGE}?done=removed&n=${String(freed)}`);
  },
);

/** Whose home this is, and how they get in. The way in never reaches the audit log. */
export const saveHomeAction = withPermission<[FormData], void>(
  "turnover:assign",
  {
    scope: "organization",
    subject: (fd) => ({ kind: "home_cleaning", id: text(fd, "propertyId") }),
    auditInput: (fd) => ({ assigneeId: text(fd, "assigneeId") }),
  },
  async (ctx, fd) => {
    const propertyId = uuid.parse(fd.get("propertyId"));
    const given = await saveHome(ctx, {
      propertyId,
      assigneeId: uuid.nullable().parse(text(fd, "assigneeId") || null),
      access: text(fd, "access").slice(0, 2000),
    });
    revalidatePath("/operations", "layout");
    ctx.goTo(`${PAGE}?home=${propertyId}&n=${String(given)}#homes`);
  },
);
