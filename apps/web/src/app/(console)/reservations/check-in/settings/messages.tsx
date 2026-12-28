"use client";

import { useOptimistic, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { ReadOnly, useMay } from "@/components/doors";
import Link from "@/components/link";
import { Alert, announce, Card } from "@/components/ui";
import type { CheckInMessages } from "@/server/check-in-setup";
import { setCheckInMessageAction } from "../check-in.actions";

type Which = keyof CheckInMessages;
/** When they go out, until the host changes it in the inbox. */
const PLAN: Readonly<Record<Which, { days: number; at: string }>> = {
  invite: { days: 7, at: "10:00" },
  remind: { days: 1, at: "10:00" },
};

/**
 * Two switches instead of ten templates and two rules (spec 09 §9.5). Whoever is done is never
 * written to, and nobody hears of it twice within a day.
 */
export function AutoMessages({
  messages,
  asks,
}: {
  messages: CheckInMessages;
  /** The form asks something: otherwise there is nothing to write to a guest about. */
  asks: boolean;
}) {
  const t = useTranslations("checkInSetup.messages");
  const [failed, setFailed] = useState(false);
  const [busy, start] = useTransition();
  const edits = useMay()("automation:manage");
  const [on, flip] = useOptimistic(
    { invite: messages.invite?.on === true, remind: messages.remind?.on === true },
    (now, x: { which: Which; on: boolean }) => ({ ...now, [x.which]: x.on }),
  );
  const set = (which: Which, on: boolean) =>
    start(async () => {
      flip({ which, on });
      const r = await setCheckInMessageAction({ which, on }).catch(() => null);
      setFailed(!r?.ok);
      announce(r?.ok ? t(on ? "isOn" : "isOff") : t("failed"));
    });
  return (
    <Card
      id="messages"
      title={t("title")}
      description={t("sub")}
      className="flex scroll-mt-24 flex-col gap-4"
      data-testid="check-in-messages"
    >
      {failed ? <Alert>{t("failed")}</Alert> : null}
      <div className="flex flex-col gap-3">
        <ReadOnly unless="automation:manage" quiet>
          {(["invite", "remind"] as const).map((which) => (
            <label key={which} className="flex items-start gap-2.5 text-sm">
              <input
                type="checkbox"
                checked={on[which]}
                disabled={busy || (!asks && !on[which])}
                onChange={(e) => set(which, e.target.checked)}
                data-testid={`tell-${which}`}
                className="mt-0.5 h-4.5 w-4.5 shrink-0 rounded-md border-border accent-accent"
              />
              <span>
                <span className="block font-semibold">{t(`${which}.name`)}</span>
                <span className="block text-xs leading-relaxed text-muted">
                  {t(`${which}.when`, {
                    days: messages[which]?.days ?? PLAN[which].days,
                    at: messages[which]?.at ?? PLAN[which].at,
                  })}
                </span>
              </span>
            </label>
          ))}
        </ReadOnly>
      </div>
      <p className="text-xs text-muted">
        {t("late")}{" "}
        {edits ? (
          <Link
            href="/inbox/automation"
            closed="gone"
            className="font-semibold text-accent hover:underline"
          >
            {t("change")}
          </Link>
        ) : null}
      </p>
    </Card>
  );
}
