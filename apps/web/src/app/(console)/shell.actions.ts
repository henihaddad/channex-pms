"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { LINK_LANGUAGES } from "@pms/core";
import { LOCALES } from "@/i18n/request";
import { keepLanguage, memberships } from "@/server/auth-flows";
import { currentLink, forgetLink } from "@/server/link";
import { COOKIES, currentSession, setCurrentOrg } from "@/server/session";
import { publicAction } from "@/server/public";

/**
 * The console's language, per user and browser (spec 13 §13.8), chosen from the header. Behind a link
 * it is the person's, on every phone they open it on, and this browser remembers nothing of it.
 */
export const setLocaleAction = publicAction<[FormData], void>("auth", async (fd) => {
  const locale = String(fd.get("locale") ?? "");
  const link = await currentLink();
  if (!((link ? LINK_LANGUAGES : LOCALES) as readonly string[]).includes(locale)) return;
  if (link) {
    await keepLanguage({ id: link.userId, locale: link.locale }, locale);
    await forgetLink();
    revalidatePath("/", "layout");
    return;
  }
  const jar = await cookies();
  jar.set(COOKIES.locale, locale, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
  });
  const session = await currentSession();
  if (session) await keepLanguage({ id: session.userId }, locale);
  revalidatePath("/", "layout");
});

/** Another organization somebody belongs to; which one this browser is in is a cookie (spec 02 §2.6). */
export const switchOrgAction = publicAction<[FormData], void>("auth", async (fd) => {
  const session = await currentSession();
  if (!session) redirect("/login");
  const mine = await memberships(session.userId);
  const wanted = mine.find((m) => m.orgId === fd.get("orgId"));
  if (wanted) await setCurrentOrg(wanted.orgId);
  revalidatePath("/", "layout");
  redirect("/");
});
