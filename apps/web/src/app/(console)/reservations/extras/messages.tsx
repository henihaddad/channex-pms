"use client";

import { useOptimistic, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { ReadOnly, useMay } from "@/components/doors";
import Link from "@/components/link";
import { OFFER_MESSAGES, type OfferMessage } from "@/components/stay-extras-text";
import { Alert, announce, Card } from "@/components/ui";
import type { ExtrasPage } from "@/server/stay-extras";
import { setOfferMessageAction } from "./extras.actions";

/**
 * Two switches instead of a template and two rules. A message only goes to a guest who can
 * really have something, so switching this on never sends an empty promise.
 */
export function Messages({ messages }: { messages: ExtrasPage["messages"] }) {
  const t = useTranslations("stayExtras.messages");
  const [failed, setFailed] = useState(false);
  const [busy, start] = useTransition();
  const edits = useMay()("automation:manage");
  // the switch moves with the finger; it goes back by itself when the server says no
  const [on, flip] = useOptimistic(
    { arrival: messages.arrival?.on === true, departure: messages.departure?.on === true },
    (now, x: { which: OfferMessage; on: boolean }) => ({ ...now, [x.which]: x.on }),
  );
  const set = (which: OfferMessage, on: boolean) =>
    start(async () => {
      flip({ which, on });
      const r = await setOfferMessageAction({ which, on }).catch(() => null);
      setFailed(!r?.ok);
      announce(r?.ok ? t(on ? "isOn" : "isOff") : t("failed"));
    });
  return (
    <Card title={t("title")} description={t("sub")} data-testid="extra-messages">
      {failed ? <Alert className="mb-3">{t("failed")}</Alert> : null}
      <div className="flex flex-col gap-3">
        <ReadOnly unless="automation:manage" quiet>
          {(["arrival", "departure"] as const).map((which) => {
            const m = messages[which];
            return (
              <label key={which} className="flex items-start gap-2.5 text-sm">
                <input
                  type="checkbox"
                  checked={on[which]}
                  disabled={busy}
                  onChange={(e) => set(which, e.target.checked)}
                  data-testid={`tell-${which}`}
                  className="mt-0.5 h-4.5 w-4.5 shrink-0 rounded-md border-border accent-accent"
                />
                <span>
                  <span className="block font-semibold">{t(`${which}.name`)}</span>
                  <span className="block text-xs leading-relaxed text-muted">
                    {t(`${which}.when`, {
                      days: m?.days ?? OFFER_MESSAGES[which].offsetDays,
                      at: m?.at ?? OFFER_MESSAGES[which].atLocalTime,
                    })}
                  </span>
                </span>
              </label>
            );
          })}
        </ReadOnly>
      </div>
      {edits ? (
        <p className="mt-3 text-xs text-muted empty:hidden">
          <Link
            href="/inbox/automation"
            closed="gone"
            className="font-semibold text-accent hover:underline"
          >
            {t("change")}
          </Link>
        </p>
      ) : null}
    </Card>
  );
}
