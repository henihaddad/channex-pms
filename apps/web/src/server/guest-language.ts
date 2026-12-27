import { cookies, headers } from "next/headers";
import { GUEST_LOCALES } from "@pms/jobs";
import { COOKIES } from "./session";

const written = (tag: string): string | null => {
  const language = tag.trim().slice(0, 2).toLowerCase();
  return language in GUEST_LOCALES ? language : null;
};

/**
 * The language to write to this guest in: the one they picked on our pages, else the first of
 * their browser's that we write mails and messages in. That is more than the pages speak, so a
 * Spanish guest reads the booking site in English and gets the confirmation in Spanish.
 */
export async function guestLanguage(): Promise<string> {
  const picked = written((await cookies()).get(COOKIES.locale)?.value ?? "");
  if (picked) return picked;
  for (const part of ((await headers()).get("accept-language") ?? "").split(",")) {
    const language = written(part);
    if (language) return language;
  }
  return "en";
}
