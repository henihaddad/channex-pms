"use client";

import { useTranslations } from "next-intl";
import { useChange } from "@/components/use-change";
import { wrongAnswerAction } from "./inbox.actions";

/** Under an answer that went out by itself: "That was wrong", and from then on people answer here. */
export function WrongAnswer({
  wrong,
  ...at
}: {
  threadId: string;
  propertyId: string;
  messageId: string;
  wrong: boolean;
}) {
  const t = useTranslations("replies.auto");
  const { toast, busy, change } = useChange();
  const say = (on: boolean) => () => wrongAnswerAction({ ...at, wrong: on });
  return (
    <div
      className="mt-1 flex flex-wrap gap-x-2 text-xs"
      data-testid="wrong-answer"
      data-wrong={wrong}
    >
      {wrong ? <span>{t("marked")}</span> : null}
      <button
        type="button"
        disabled={busy}
        onClick={() =>
          change(say(!wrong), t(wrong ? "said.right" : "said.wrong"), { back: say(wrong) })
        }
        className="font-semibold underline disabled:opacity-60 pointer-coarse:min-h-11"
      >
        {t(wrong ? "press.right" : "press.wrong")}
      </button>
      {toast}
    </div>
  );
}
