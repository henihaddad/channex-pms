"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { inboxPulseAction } from "./inbox.actions";

const EVERY_MS = 15_000;

/**
 * Keeps the inbox current while somebody looks at it: a new guest message or a colleague's reply
 * appears by itself, and a colleague typing in the same conversation is named before two answers
 * go out (spec 09 §9.4). Quiet while the tab is hidden.
 */
export function Presence({
  threadId,
  stamp,
  others,
}: {
  threadId: string | null;
  /** The newest change the page was drawn with. */
  stamp: string;
  /** Unsent drafts by colleagues, from the server. */
  others: Array<{ name: string; ago: string }>;
}) {
  const t = useTranslations("replies");
  const router = useRouter();
  const [writing, setWriting] = useState<string[]>([]);
  const seen = useRef(stamp);
  useEffect(() => {
    seen.current = stamp;
  }, [stamp]);
  useEffect(() => {
    let live = true;
    const look = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const p = await inboxPulseAction({ threadId });
        if (!live) return;
        setWriting(p.writing);
        if (p.stamp !== seen.current) {
          seen.current = p.stamp;
          router.refresh();
        }
      } catch {
        // signed out or offline: the next click says so better than a poll does
      }
    };
    const h = setInterval(() => void look(), EVERY_MS);
    const shown = () => void look();
    document.addEventListener("visibilitychange", shown);
    return () => {
      live = false;
      clearInterval(h);
      document.removeEventListener("visibilitychange", shown);
    };
  }, [threadId, router]);
  if (!threadId) return null;
  const names = [...new Set(writing)];
  const drafts = others.filter((o) => !names.includes(o.name));
  return (
    <div role="status" data-testid="presence" className="text-xs text-warning-soft-foreground">
      {names.length > 0 ? (
        <p className="rounded-xl bg-warning-soft px-3 py-2 font-semibold">
          {t("presence.writing", { name: names.join(", "), n: names.length })}
        </p>
      ) : drafts.length > 0 ? (
        <p className="rounded-xl bg-warning-soft px-3 py-2">
          {t("presence.draft", { name: drafts[0]!.name, ago: drafts[0]!.ago })}
        </p>
      ) : null}
    </div>
  );
}
