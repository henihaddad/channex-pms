"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { LOCALES } from "@/i18n/request";
import { keepLanguage, memberships } from "@/server/auth-flows";
import { COOKIES, currentSession, setCurrentOrg } from "@/server/session";
import { publicAction } from "@/server/public";

/** The console's language, per user and browser (spec 13 §13.8), chosen from the header. */
export const setLocaleAction = publicAction<[FormData], void>("auth", async (fd) => {
  const locale = String(fd.get("locale") ?? "");
  if (!(LOCALES as readonly string[]).includes(locale)) return;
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

/** Somebody who works for two managers goes over to the other one's console. */
export const switchOrgAction = publicAction<[FormData], void>("auth", async (fd) => {
  const session = await currentSession();
  if (!session) redirect("/login");
  const theirs = (await memberships(session.userId)).find((o) => o.orgId === fd.get("org"));
  if (theirs) await setCurrentOrg(theirs.orgId);
  revalidatePath("/", "layout");
  redirect("/");
});
