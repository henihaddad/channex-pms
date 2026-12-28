"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { AUTOPILOT_MODES, type AutopilotMode, type AutopilotSettings } from "@pms/core";
import { AutopilotIcon } from "@/components/autopilot-bubbles";
import { May } from "@/components/doors";
import { Alert, announce, Chip, cn, ConfirmSubmit, SubmitButton } from "@/components/ui";
import { setPortfolioModeAction } from "./autopilot.actions";

const ICON = { off: "person", draft: "draft", send: "send" } as const;
/** Fewer drafts than this say nothing about how good they are. */
const ENOUGH_DRAFTS = 5;

/**
 * Off, drafts, on its own: one step at a time, each a click away from the other (spec 09
 * §9.11, AP-2). The last step asks once and says what it will and will not do.
 */
export function Ladder({
  settings,
  drafts,
}: {
  settings: Pick<AutopilotSettings, "mode" | "waitMinutes" | "hours">;
  /** The last drafts people sent, and how many went out as written. */
  drafts: { used: number; unchanged: number };
}) {
  const t = useTranslations("autopilot");
  const [failed, setFailed] = useState(false);
  const { mode, hours } = settings;
  const choose = async (next: AutopilotMode) => {
    const r = await setPortfolioModeAction({ mode: next }).catch(() => null);
    setFailed(!r?.ok);
    announce(r?.ok ? t("saved") : t("failed"));
  };
  const proven =
    mode === "draft" &&
    drafts.used >= ENOUGH_DRAFTS &&
    drafts.unchanged >= Math.ceil(drafts.used * 0.8);

  return (
    <section aria-label={t("ladder.title")} className="flex flex-col gap-3">
      {failed ? <Alert>{t("failed")}</Alert> : null}
      <ol className="grid gap-3 md:grid-cols-3">
        {AUTOPILOT_MODES.map((step, i) => {
          const on = step === mode;
          const name = t(`ladder.${step}.name`);
          return (
            <li
              key={step}
              aria-current={on ? "step" : undefined}
              data-testid={`autopilot-step-${step}`}
              data-on={on ? "1" : "0"}
              className={cn(
                "flex flex-col gap-2 rounded-card border p-5",
                on ? "border-accent bg-accent-soft/40" : "border-border bg-surface",
              )}
            >
              <div className="flex items-center gap-2.5">
                <span
                  className={cn(
                    "grid size-8 place-items-center rounded-full",
                    on ? "bg-accent text-accent-foreground" : "bg-default text-muted",
                  )}
                >
                  <AutopilotIcon name={ICON[step]} size={16} />
                </span>
                <h2 className="min-w-0 flex-1 text-base font-bold">
                  <span className="sr-only">{t("ladder.stepOf", { n: i + 1 })}: </span>
                  {name}
                </h2>
                {on ? (
                  <Chip color="accent" variant="primary" size="sm">
                    {t("ladder.now")}
                  </Chip>
                ) : null}
              </div>
              <p className="flex-1 text-sm leading-relaxed text-muted">
                {step === "send"
                  ? t("ladder.send.text", { minutes: settings.waitMinutes })
                  : t(`ladder.${step}.text`)}
              </p>
              {step === "send" && proven ? (
                <p
                  className="flex items-start gap-1.5 text-sm font-semibold text-accent"
                  data-testid="autopilot-nudge"
                >
                  <AutopilotIcon name="done" size={16} className="mt-0.5" />
                  {t("ladder.nudge", drafts)}
                </p>
              ) : null}
              {on ? null : (
                <May do="automation:manage">
                  {" "}
                  <form action={() => choose(step)} className="mt-1">
                    {step === "send" ? (
                      <ConfirmSubmit
                        variant={mode === "draft" ? "primary" : "secondary"}
                        size="sm"
                        title={t("ladder.confirmTitle")}
                        body={hours ? t("ladder.confirmBodyHours", hours) : t("ladder.confirmBody")}
                        confirmLabel={t("ladder.confirm")}
                        cancelLabel={t("ladder.cancel")}
                        aria-label={`${t("ladder.use")}: ${name}`}
                        testId="autopilot-use-send"
                      >
                        {t("ladder.use")}
                      </ConfirmSubmit>
                    ) : (
                      <SubmitButton
                        variant={mode === "off" ? "primary" : "secondary"}
                        size="sm"
                        aria-label={`${t("ladder.use")}: ${name}`}
                        testId={`autopilot-use-${step}`}
                      >
                        {t("ladder.use")}
                      </SubmitButton>
                    )}
                  </form>
                </May>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
