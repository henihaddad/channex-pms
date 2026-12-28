"use client";

import { useOptimistic, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import type { ReadyKey } from "@pms/jobs";
import { useMay } from "@/components/doors";
import { Alert, announce, Button, Chip } from "@/components/ui";
import { setReadyMessagesAction } from "../../messages.actions";

/** One message, on or off. The switch moves with the finger and goes back when the server says no. */
export function MessageSwitch({ of, on, name }: { of: ReadyKey; on: boolean; name: string }) {
  const t = useTranslations("readyMessages");
  const [failed, setFailed] = useState(false);
  const [busy, start] = useTransition();
  const [shown, flip] = useOptimistic(on);
  if (!useMay()("automation:manage"))
    return (
      <Chip size="sm" color={on ? "success" : "default"} data-testid={`ready-${of}`}>
        {t(on ? "on" : "off")}
      </Chip>
    );
  return (
    <div className="flex flex-col items-end gap-1">
      <label className="flex items-center gap-2 text-sm font-semibold">
        <input
          type="checkbox"
          role="switch"
          checked={shown}
          disabled={busy}
          aria-label={name}
          onChange={(e) => {
            const next = e.target.checked;
            start(async () => {
              flip(next);
              const ok = await setReadyMessagesAction({ keys: [of], on: next }).then(
                () => true,
                () => false,
              );
              setFailed(!ok);
              announce(t(ok ? (next ? "isOn" : "isOff") : "failed", { name }));
            });
          }}
          data-testid={`ready-${of}`}
          className="h-4.5 w-4.5 shrink-0 rounded-md border-border accent-accent"
        />
        <span aria-hidden="true">{t(shown ? "on" : "off")}</span>
      </label>
      {failed ? <span className="text-xs text-danger">{t("failed", { name })}</span> : null}
    </div>
  );
}

/** Everything that is still off, in one go. */
export function SwitchAllOn({ keys }: { keys: ReadyKey[] }) {
  const t = useTranslations("readyMessages");
  const [failed, setFailed] = useState(false);
  const [busy, start] = useTransition();
  if (!useMay()("automation:manage") || keys.length === 0) return null;
  return (
    <>
      <Button
        type="button"
        variant="primary"
        disabled={busy}
        data-testid="ready-all"
        onClick={() =>
          start(async () => {
            const ok = await setReadyMessagesAction({ keys, on: true }).then(
              () => true,
              () => false,
            );
            setFailed(!ok);
            announce(t(ok ? "allOn" : "allFailed"));
          })
        }
      >
        {t("switchAll", { n: keys.length })}
      </Button>
      {failed ? <Alert live={false}>{t("allFailed")}</Alert> : null}
    </>
  );
}
