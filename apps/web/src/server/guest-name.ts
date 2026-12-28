import { getTranslations } from "next-intl/server";

type Name = string | null | undefined;

/** What to call a guest: the name on file, or words that fit the place where it stands. */
export interface GuestNames {
  /** By itself, in a title or a list. */
  named: (name: Name) => string;
  /** Inside a sentence about the guest of this page or row. */
  called: (name: Name) => string;
  /** Inside a sentence that is about somebody else already. */
  other: (name: Name) => string;
}

/** For a guest without a name on file: erased (spec 08 GST-6), or the channel never said. */
export async function guestNames(): Promise<GuestNames> {
  const t = await getTranslations("guests");
  return {
    named: (name) => name || t("nameless"),
    called: (name) => name || t("thisGuest"),
    other: (name) => name || t("anotherGuest"),
  };
}

/** "Ana" of "Ana Silva": how a message begins and a button says who it is for. */
export const firstOf = (name: string): string => name.split(" ")[0] ?? "";
