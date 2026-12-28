import type { ReactNode } from "react";
import type { NoticeTopic } from "@pms/core";
import { navIcons } from "@/app/(console)/nav-icons";

/** What a notification is about, at a glance; the words beside it always say it too. */
export const TOPIC_ICONS: Record<NoticeTopic, ReactNode> = {
  bookings: navIcons.calendar,
  requests: navIcons.help,
  messages: navIcons.inbox,
  reviews: navIcons.star,
  money: navIcons.financials,
  channels: navIcons.channels,
  cleaning: navIcons.sparkle,
  ready: navIcons.key,
  problems: navIcons.wrench,
  owners: navIcons.owners,
  my_work: navIcons.check,
};
