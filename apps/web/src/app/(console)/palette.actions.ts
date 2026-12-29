"use server";

import { getLocale, getTranslations } from "next-intl/server";
import type { PaletteFound } from "@/components/ui/command-palette";
import { findAnything } from "@/server/palette";
import { withPermission } from "@/server/with-permission";
import { paletteRows } from "./palette-rows";

/**
 * What ⌘K searches: guests, their reservations, and properties. A read of a few rows, never
 * audited, so typing in the palette does not fill the activity log.
 */
export const paletteSearch = withPermission<[{ q: string }], PaletteFound>(
  "booking:read",
  { scope: "organization", audit: false },
  async (ctx, { q }) => {
    const found = await findAnything(ctx, q);
    const [row, guest, state, locale] = await Promise.all([
      getTranslations("nav.palette.rows"),
      getTranslations("guests"),
      getTranslations("properties.states"),
      getLocale(),
    ]);
    return paletteRows(found, { row, guest, state, locale });
  },
);
