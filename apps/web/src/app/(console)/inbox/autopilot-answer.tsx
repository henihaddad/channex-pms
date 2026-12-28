"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { AutopilotIcon, DraftBubble } from "@/components/autopilot-bubbles";
import Link from "@/components/link";
import { announce, Button } from "@/components/ui";
import {
  holdDraftAction,
  pauseAutopilotAction,
  sendDraftAction,
  wrongAnswerAction,
} from "./autopilot/autopilot.actions";

/** One autopilot button at a time, with what went wrong when it did. */
function useAct() {
  const t = useTranslations("autopilot");
  const router = useRouter();
  const [busy, start] = useTransition();
  const [problem, setProblem] = useState<string | null>(null);
  const act = (step: () => Promise<{ ok: boolean; code?: string }>) =>
    start(async () => {
      const r = await step().catch(() => ({ ok: false, code: "failed" }));
      const text = r.ok ? null : r.code === "already_settled" ? t("gone") : t("failed");
      setProblem(text);
      if (text) announce(text);
      // somebody else was first: show what they did
      if (r.code === "already_settled") router.refresh();
    });
  return { busy, problem, act };
}

/** How often the page looks again once the time is up: the worker sends within a minute. */
const LOOK_AGAIN_MS = 8_000;

/**
 * The answer that goes out by itself, where it will stand in the conversation, with its time
 * running (spec 09 §9.11, AP-5). Three ways to step in, all one click.
 */
export function WaitingAnswer({
  decisionId,
  propertyId,
  text,
  sources,
  sendAfter,
  nowIso,
}: {
  decisionId: string;
  propertyId: string;
  text: string;
  sources: string;
  sendAfter: string;
  /** The server's clock: the first paint must not depend on the reader's. */
  nowIso: string;
}) {
  const t = useTranslations("autopilot.thread");
  const router = useRouter();
  const { busy, problem, act } = useAct();
  const total = Math.max(0, Math.ceil((Date.parse(sendAfter) - Date.parse(nowIso)) / 1_000));
  const [left, setLeft] = useState(total);
  useEffect(() => {
    const started = Date.now();
    const tick = window.setInterval(
      () => setLeft(Math.max(0, total - Math.floor((Date.now() - started) / 1_000))),
      1_000,
    );
    return () => window.clearInterval(tick);
  }, [total]);
  const due = left === 0;
  useEffect(() => {
    if (!due) return;
    const look = window.setInterval(() => router.refresh(), LOOK_AGAIN_MS);
    return () => window.clearInterval(look);
  }, [due, router]);
  const clock = `${String(Math.floor(left / 60))}:${String(left % 60).padStart(2, "0")}`;
  const id = { propertyId, decisionId };
  return (
    <div
      className="flex w-full max-w-[85%] flex-col items-end gap-2 self-end"
      data-testid="autopilot-waiting"
    >
      <DraftBubble className="max-w-full" testId="autopilot-text">
        {text}
      </DraftBubble>
      <p className="flex flex-wrap items-center justify-end gap-x-1.5 text-end text-xs text-muted">
        <AutopilotIcon name="wait" size={14} className="text-accent" />
        <strong className="font-semibold text-foreground tabular-nums">
          {due ? t("goingOut") : t("waiting", { time: clock })}
        </strong>
        <span>· {t("from", { sources })}</span>
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          size="sm"
          variant="secondary"
          disabled={busy}
          onClick={() => act(() => holdDraftAction({ ...id, how: "stop" }))}
          data-testid="autopilot-stop"
        >
          {t("stop")}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          disabled={busy}
          onClick={() => act(() => holdDraftAction({ ...id, how: "edit" }))}
          data-testid="autopilot-edit"
        >
          {t("edit")}
        </Button>
        <Button
          size="sm"
          disabled={busy}
          onClick={() => act(() => sendDraftAction(id))}
          data-testid="autopilot-send-now"
        >
          {t("sendNow")}
        </Button>
      </div>
      {problem ? (
        <p role="alert" className="text-xs text-danger">
          {problem}
        </p>
      ) : null}
    </div>
  );
}

/** Under an answer it sent: what it was made from, and the way to object (AP-6). */
export function SentAnswer({
  decisionId,
  propertyId,
  wrong,
  guideHref,
}: {
  decisionId: string;
  propertyId: string;
  wrong: boolean;
  /** The page of the guide it quoted, to put it right at the source. */
  guideHref: string | null;
}) {
  const t = useTranslations("autopilot.thread");
  const { busy, problem, act } = useAct();
  return (
    <p className="mt-1 text-end text-xs text-muted" data-testid="autopilot-sent">
      {wrong ? (
        <>
          {t("markedWrong")}{" "}
          {guideHref ? (
            <Link href={guideHref} className="font-semibold text-accent hover:underline">
              {t("fixGuide")}
            </Link>
          ) : null}
        </>
      ) : (
        <button
          type="button"
          disabled={busy}
          onClick={() => act(() => wrongAnswerAction({ propertyId, decisionId }))}
          className="font-semibold hover:text-foreground hover:underline"
          data-testid="autopilot-wrong"
        >
          {t("wrong")}
        </button>
      )}
      {problem ? <span className="ms-2 text-danger">{problem}</span> : null}
    </p>
  );
}

/** In the conversation's menu: out of this one for a day or a week. */
export function PauseAutopilot({ propertyId, threadId }: { propertyId: string; threadId: string }) {
  const t = useTranslations("autopilot.thread");
  const { busy, problem, act } = useAct();
  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs font-semibold">{t("pause")}</p>
      <div className="flex flex-wrap gap-2">
        {[24, 168].map((hours) => (
          <Button
            key={hours}
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={() => act(() => pauseAutopilotAction({ propertyId, threadId, hours }))}
            data-testid={`autopilot-pause-${String(hours)}`}
          >
            {t("pauseHours", { hours })}
          </Button>
        ))}
      </div>
      {problem ? <p className="text-xs text-danger">{problem}</p> : null}
    </div>
  );
}

export function ResumeAutopilot({
  propertyId,
  threadId,
}: {
  propertyId: string;
  threadId: string;
}) {
  const t = useTranslations("autopilot.thread");
  const { busy, act } = useAct();
  return (
    <Button
      size="sm"
      variant="secondary"
      disabled={busy}
      onClick={() => act(() => pauseAutopilotAction({ propertyId, threadId, hours: null }))}
      data-testid="autopilot-resume"
    >
      {t("resume")}
    </Button>
  );
}
