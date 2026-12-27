"use client";

import { useRef } from "react";
import { useFormStatus } from "react-dom";
import { useTranslations } from "next-intl";
import { SMART_PRICING_MODES, type SmartPricingMode } from "@pms/core";
import { cn } from "@/components/ui/cn";
import { ConfirmDialog } from "@/components/ui/submit";
import { setAllModesAction, setModeAction } from "./rules.actions";

/**
 * Off, suggest or automatic, for one listing or for all of them. One press takes effect, except
 * where it would surprise: switching off asks what happens to the prices the rules set, and
 * letting them set prices everywhere asks first (YR-6).
 */
export function ModeSwitch({
  of,
  mode,
  name,
  priced,
  back,
}: {
  /** One listing, or how many when it is all of them. */
  of: { propertyId: string } | { total: number };
  /** Null when the listings differ. */
  mode: SmartPricingMode | null;
  /** The listing, or "All listings". */
  name: string;
  /** Nights the rules price here now. */
  priced: number;
  /** Where to come back to: the listing's own page instead of the overview. */
  back?: "listing";
}) {
  const one = "propertyId" in of;
  return (
    <form action={one ? setModeAction : setAllModesAction}>
      {one ? <input type="hidden" name="propertyId" value={of.propertyId} /> : null}
      {back ? <input type="hidden" name="back" value={back} /> : null}
      <Modes mode={mode} name={name} priced={priced} total={one ? null : of.total} />
    </form>
  );
}

function Modes({
  mode,
  name,
  priced,
  total,
}: {
  mode: SmartPricingMode | null;
  name: string;
  priced: number;
  total: number | null;
}) {
  const t = useTranslations("priceRules");
  const { pending, data } = useFormStatus();
  const off = useRef<HTMLDialogElement>(null);
  const auto = useRef<HTMLDialogElement>(null);
  // the choice shows while the server applies it
  const shown = pending ? data.get("mode") : mode;
  const asks = {
    off: priced > 0 ? off : null,
    suggest: null,
    auto: total === null ? null : auto,
  };
  return (
    <>
      <div
        role="group"
        aria-label={t("listings.modeOf", { name })}
        aria-busy={pending || undefined}
        className="inline-flex overflow-hidden rounded-full border border-border-control bg-surface text-[13px]"
      >
        {SMART_PRICING_MODES.map((m) => {
          const ask = asks[m];
          return (
            <button
              key={m}
              type={ask ? "button" : "submit"}
              name={ask ? undefined : "mode"}
              value={ask ? undefined : m}
              aria-pressed={shown === m}
              aria-haspopup={ask ? "dialog" : undefined}
              disabled={pending || mode === m}
              data-testid={`mode-${m}`}
              onClick={ask ? () => ask.current?.showModal() : undefined}
              className={cn(
                "px-3.5 py-1.75 font-semibold whitespace-nowrap focus-visible:-outline-offset-4 pointer-coarse:min-h-11",
                shown === m
                  ? "bg-foreground text-background focus-visible:outline-background"
                  : "text-muted hover:bg-default hover:text-foreground disabled:opacity-60",
              )}
            >
              {t(`mode.${m}`)}
            </button>
          );
        })}
      </div>
      {priced > 0 ? (
        <ConfirmDialog
          ref={off}
          title={t("mode.offTitle", { name })}
          body={
            <>
              <p>{t("mode.offBody", { n: priced })}</p>
              <div className="mt-3 flex flex-col gap-2 text-foreground">
                {(["restore", "keepPrices"] as const).map((k) => (
                  <label key={k} className="flex items-start gap-2.5">
                    <input
                      type="radio"
                      name="restore"
                      value={k === "restore" ? "1" : "0"}
                      defaultChecked={k === "restore"}
                      className="mt-0.75 size-4 shrink-0 accent-accent"
                    />
                    {t(`mode.${k}`)}
                  </label>
                ))}
              </div>
            </>
          }
          confirmLabel={t("mode.offConfirm")}
          cancelLabel={t("mode.offCancel")}
          variant="primary"
          name="mode"
          value="off"
          testId="mode-off-confirm"
        />
      ) : null}
      {total === null ? null : (
        <ConfirmDialog
          ref={auto}
          title={t("mode.autoTitle", { n: total })}
          body={t("mode.autoBody")}
          confirmLabel={t("mode.autoConfirm")}
          cancelLabel={t("mode.autoCancel")}
          variant="primary"
          name="mode"
          value="auto"
          testId="mode-auto-confirm"
        />
      )}
    </>
  );
}
