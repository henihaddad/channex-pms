"use client";

import { useTransition } from "react";
import { useTranslations } from "next-intl";
import { announce, useToast } from "@/components/ui";

interface More {
  /** The way back, offered beside what is said. */
  back?: () => Promise<unknown>;
  /** What is said once it is taken, where "Back to how it was." may not be all there is to say. */
  undone?: Said;
  /** What the page shows until the answer is there. */
  meanwhile?: () => void;
  /** Once it is saved. */
  done?: () => void;
}
/** What is said when it is saved; a function when the words depend on the answer. */
type Said = string | (() => string);
export type Change = (run: () => Promise<unknown>, said: Said, more?: More) => void;

/** What a change answers when there is something to ask first: nothing is said, nothing is done. */
export const ASK_FIRST = Symbol("ask first");

/** One change at a time, said in a line at the bottom, with its undo; `show` says anything else there. */
export function useChange() {
  const t = useTranslations("perPlace");
  const [toast, show] = useToast();
  const [busy, start] = useTransition();
  const change: Change = (run, said, { back, undone, meanwhile, done } = {}) =>
    start(async () => {
      meanwhile?.();
      try {
        if ((await run()) === ASK_FIRST) return;
      } catch {
        return show({ text: t("failed"), error: true });
      }
      done?.();
      const text = typeof said === "string" ? said : said();
      announce(text);
      show({
        text,
        ...(back
          ? { action: { label: t("undo"), run: () => change(back, undone ?? t("undone")) } }
          : {}),
      });
    });
  return { toast, busy, change, show };
}
