"use client";

import { useLocale, useTranslations } from "next-intl";
import { day } from "@/lib/format";
import { SendThem } from "./crews/people-dialogs";
import { sendDayAction } from "./operations.actions";

/** All the cleans somebody has on a day as one message, for whoever reads chats and nothing else (CLN-3). */
export function SendDay({ who, date }: { who: { id: string; name: string }; date: string }) {
  const t = useTranslations("operations.board");
  const locale = useLocale();
  return (
    <SendThem
      why="day"
      get={() => sendDayAction({ userId: who.id, date })}
      variant="ghost"
      size="sm"
      className="-my-1 -me-3"
      aria-label={t("sendDayTo", { name: who.name, day: day(date, locale) })}
      data-testid="send-day"
    >
      {t("sendDay")}
    </SendThem>
  );
}
