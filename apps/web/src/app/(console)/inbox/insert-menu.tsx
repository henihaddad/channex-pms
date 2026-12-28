"use client";

import { useTranslations } from "next-intl";
import { PickMenu } from "@/components/pick-menu";
import type { ReplyInsert } from "@/server/replies";

const GUIDE = new Set([
  "wifi",
  "arrival",
  "parking",
  "house_rules",
  "amenities",
  "local_tips",
  "departure",
  "emergency",
  "heating",
]);

/** The guide at the cursor: press "/" on an empty line, or the button, type a few letters, Enter. */
export function InsertMenu({
  items,
  open,
  onOpen,
  onPick,
  onClose,
}: {
  items: readonly ReplyInsert[];
  open: boolean;
  onOpen: () => void;
  onPick: (text: string) => void;
  onClose: () => void;
}) {
  const t = useTranslations("replies");
  const tg = useTranslations("guides.sections");
  return (
    <PickMenu
      items={items.map((i) => ({
        id: i.id,
        name: GUIDE.has(i.kind) ? tg(i.kind) : t(`sentences.${i.kind}`),
        hint: i.text.replace(/\n+/g, " · "),
      }))}
      label={t("insert.open")}
      search={t("insert.search")}
      none={t("insert.none")}
      shortcut="/"
      open={open}
      onOpen={onOpen}
      onPick={(id) => {
        const item = items.find((i) => i.id === id);
        if (item) onPick(item.text);
      }}
      onClose={onClose}
      className="end-0 bottom-full mb-1.5"
    />
  );
}
