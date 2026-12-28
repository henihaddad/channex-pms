"use client";

import { useTranslations } from "next-intl";
import { addressLine } from "@pms/core";
import { cn } from "@/components/ui";

/** A finger needs 44px: every control on this screen is at least that tall. */
export const TAP = "min-h-11";
export const FOCUS = "focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none";

/** The way there, in whatever map the phone opens. */
export function Directions({
  address,
  dark = false,
}: {
  address: Record<string, string>;
  dark?: boolean;
}) {
  const t = useTranslations("cleaner");
  if (!address.city) return null;
  return (
    <a
      className={cn(
        TAP,
        "inline-flex items-center px-1 text-xs underline underline-offset-2 focus-visible:ring-2 focus-visible:outline-none",
        dark
          ? "text-background focus-visible:ring-background"
          : "font-semibold text-accent focus-visible:ring-accent",
      )}
      href={`https://maps.google.com/?q=${encodeURIComponent(addressLine(address, "en"))}`}
    >
      {t("navigate")}
    </a>
  );
}
