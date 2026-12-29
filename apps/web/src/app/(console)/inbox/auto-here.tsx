"use client";

import { useOptimistic } from "react";
import { useTranslations } from "next-intl";
import { Switch } from "@/components/ui";
import { useChange } from "@/components/use-change";
import { autoAnswerHereAction } from "./inbox.actions";

/** Whether answers go out by themselves in this conversation, where the place allows them at all. */
export function AutoHere({
  threadId,
  propertyId,
  byHand,
}: {
  threadId: string;
  propertyId: string;
  byHand: boolean;
}) {
  const t = useTranslations("replies.auto");
  const { toast, change } = useChange();
  const [on, flip] = useOptimistic(!byHand);
  const set = (to: boolean) => () =>
    autoAnswerHereAction({ threadId, propertyId, what: to ? "by_itself" : "by_hand" });
  return (
    <>
      <Switch
        checked={on}
        onChange={(to) =>
          change(set(to), t(to ? "said.by_itself" : "said.by_hand"), {
            back: set(!to),
            meanwhile: () => flip(to),
          })
        }
        description={t("hereHint")}
        testId="auto-here"
      >
        {t("title")}
      </Switch>
      {toast}
    </>
  );
}
