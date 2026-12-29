"use client";

import { createContext, use, useRef, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import {
  askToStayOnAction,
  hideOpportunityAction,
  takeOpportunitiesAction,
  undoPressAction,
} from "@/app/(console)/calendar/opportunities/opportunities.actions";
import { waitingReplyAction } from "@/app/(console)/inbox/inbox.actions";
import { useChanges } from "@/components/changes";
import { ASK_FIRST } from "@/components/use-change";
import { dayMonth } from "@/lib/format";
import { called, takenWords, type Say } from "@/lib/opportunity-words";
import type { PressView, Spotted, Taken } from "@/server/opportunities";

type Waiting = NonNullable<PressView["waiting"]>;

/** Where somebody who works by keyboard goes on from: the row they pressed is gone a moment later. */
const GoOn = createContext<() => void>(() => {});

/** The part of the page that changes: what is worth doing, and what somebody did about it. */
export function OpportunityList({ children }: { children: ReactNode }) {
  const list = useRef<HTMLDivElement>(null);
  return (
    <GoOn value={() => list.current?.focus({ preventScroll: true })}>
      <div ref={list} tabIndex={-1} className="flex flex-col gap-5 outline-none">
        {children}
      </div>
    </GoOn>
  );
}

export const useWords = () => {
  const t = useTranslations("opportunities");
  return { t, say: t as unknown as Say, locale: useLocale() };
};

/** The presses of this page. Each says what it did, and can be taken back. */
export function useDoing() {
  const { t, say, locale } = useWords();
  const tp = useTranslations("perPlace");
  const router = useRouter();
  const goOn = use(GoOn);
  const { busy, change, show } = useChanges();
  /** Said instead of what was asked for: the calendar moved since the page was drawn. */
  const nothing = (text: string) => {
    show({ text });
    return ASK_FIRST;
  };

  const undo = (press: () => string) => {
    let kept = 0;
    return {
      back: async () => {
        kept = (await undoPressAction(press())).kept;
      },
      undone: () => (kept > 0 ? t("said.undoneBut", { n: kept }) : tp("undone")),
    };
  };
  const take = (items: readonly Spotted[]) => {
    let taken: Taken | null = null;
    change(
      async () => {
        const seen = items.map((o) => o.seen);
        const propertyIds = [...new Set(items.map((o) => o.propertyId))];
        taken = await takeOpportunitiesAction({ seen, propertyIds });
        return taken.press ? null : nothing(t("said.gone"));
      },
      () => takenWords(taken!, items[0]!.place, say, locale),
      { ...undo(() => taken!.press!), done: goOn },
    );
  };
  const hide = (o: Spotted) => {
    let hidden: { press: string; until: string | null } | null = null;
    change(
      async () => {
        hidden = await hideOpportunityAction({ key: o.key, propertyId: o.propertyId });
        return hidden ? null : nothing(t("said.gone"));
      },
      () =>
        hidden!.until
          ? t("said.hiddenUntil", { day: dayMonth(hidden!.until, locale) })
          : t("said.hidden"),
      { ...undo(() => hidden!.press), done: goOn },
    );
  };
  const callBack = (message: () => Waiting) => {
    let left = false;
    return {
      back: async () => {
        left = (await waitingReplyAction({ ...message(), what: "back" })) === null;
        router.refresh();
      },
      undone: () => t(left ? "ask.tooLate" : "ask.back"),
    };
  };
  const ask = (o: Spotted, bookingId: string, body: string) => {
    const { propertyId } = o;
    let sent: { threadId: string; messageId: string } | null = null;
    change(
      async () => {
        sent = await askToStayOnAction({ bookingId, propertyId, body });
        return sent ? null : nothing(t("ask.gone"));
      },
      t("ask.leaving", called(o.guest?.first ?? "")),
      { ...callBack(() => ({ ...sent!, propertyId })), done: goOn },
    );
  };
  /** The same way back, days later, from the list of what was done. */
  const takeBack = (p: PressView) => {
    const { back, undone } = p.waiting ? callBack(() => p.waiting!) : undo(() => p.id);
    change(back, undone, { done: goOn });
  };
  return { busy, take, hide, ask, takeBack };
}
