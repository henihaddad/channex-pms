"use client";

import { useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui";

/** The first ones of a long list, and a button that brings the others. */
export function useFirst<T>(
  items: readonly T[],
  most: number,
): [first: readonly T[], more: ReactNode] {
  const t = useTranslations("answersPage");
  const [all, setAll] = useState(false);
  if (all || items.length <= most) return [items, null];
  return [
    items.slice(0, most),
    <div key="more" className="mt-3">
      <Button size="sm" variant="ghost" onClick={() => setAll(true)} data-testid="show-more">
        {t("more", { n: items.length - most })}
      </Button>
    </div>,
  ];
}
