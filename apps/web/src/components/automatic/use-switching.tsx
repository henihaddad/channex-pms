"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Button, Dialog } from "@/components/ui";
import { ASK_FIRST, type Change } from "@/components/use-change";
import {
  switchBackAction,
  switchMessagesAction,
} from "@/app/(console)/inbox/automation/automation.actions";
import { listed } from "@/lib/format";
import type { Switched, WasOn } from "@/server/automatic";

type Guests = Extract<Switched, { done: false }>["guests"];
interface Turn {
  /** The messages; or what keeps one first, and answers null when it could not be kept. */
  ids: string[] | (() => Promise<string[] | null>);
  on: boolean;
  /** What is said once it is done. */
  said: string;
  /** What the page shows until the answer is there. */
  meanwhile?: () => void;
  done?: () => void;
}

const NAMED = 3;

/**
 * Switching messages on and off. Guests whose moment has passed, and who could still use the
 * message, would get it within the minute: whoever switches it on says whether they shall (AUTO-10).
 */
export function useSwitching(change: Change, busy: boolean) {
  const t = useTranslations("automatic.late");
  const tp = useTranslations("perPlace");
  const locale = useLocale();
  const [asked, setAsked] = useState<{ turn: Turn; guests: Guests } | null>(null);
  const turn = (what: Turn, late: boolean | null = null) => {
    let was: WasOn[] = [];
    change(
      async () => {
        const ids = typeof what.ids === "function" ? await what.ids() : what.ids;
        if (!ids) return ASK_FIRST;
        const r = await switchMessagesAction({ ids, on: what.on, late });
        if (!r.done) {
          setAsked({ turn: { ...what, ids }, guests: r.guests });
          return ASK_FIRST;
        }
        was = r.was;
        return null;
      },
      what.said,
      {
        back: () => switchBackAction(was),
        ...(what.meanwhile ? { meanwhile: what.meanwhile } : {}),
        ...(what.done ? { done: what.done } : {}),
      },
    );
  };
  const answer = (late: boolean) => {
    if (!asked) return;
    setAsked(null);
    turn(asked.turn, late);
  };
  const n = asked?.guests.length ?? 0;
  const m = asked?.turn.ids.length ?? 0;
  const named = (asked?.guests ?? []).flatMap((g) => g.name ?? []).slice(0, NAMED);
  const rest = n > named.length ? [t("more", { n: n - named.length })] : [];
  const question = asked ? (
    <Dialog
      open
      onClose={() => setAsked(null)}
      title={t("title")}
      testId="late-guests"
      className="w-[min(36rem,calc(100vw-2rem))]"
      footer={
        // neither is the obvious one: what goes to guests cannot be taken back
        <>
          <Button variant="ghost" onClick={() => setAsked(null)}>
            {tp("cancel")}
          </Button>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => answer(false)}
            data-testid="late-not"
          >
            {t("no")}
          </Button>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => answer(true)}
            data-testid="late-too"
          >
            {t("yes", { n })}
          </Button>
        </>
      }
    >
      <p className="text-sm">
        {named.length > 0
          ? t("these", { names: listed([...named, ...rest], locale), m })
          : t("nobodyNamed", { n })}{" "}
        {t("ask", { m })}
      </p>
    </Dialog>
  ) : null;
  return { turn, question };
}
