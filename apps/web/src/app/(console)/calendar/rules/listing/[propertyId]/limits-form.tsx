"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { Input, KeptForm } from "@/components/ui";
import { SubmitButton } from "@/components/ui/submit";
import { setLimitsAction } from "../../rules.actions";

/**
 * The lowest and highest price no rule may pass, per rate plan (YR-2). A plan without its own
 * shows the listing's as a placeholder. What was typed stays when it does not read as a price.
 */
export function LimitsForm({
  propertyId,
  currency,
  plans,
}: {
  propertyId: string;
  currency: string;
  /** Amounts already written the way the host would type them. */
  plans: ReadonlyArray<{
    id: string;
    title: string;
    lowest: string;
    highest: string;
    listingLowest: string;
    listingHighest: string;
  }>;
}) {
  const t = useTranslations("priceRules.listing");
  const [state, action] = useActionState(setLimitsAction, { problem: null });
  return (
    <KeptForm action={action} className="flex flex-col gap-4">
      <input type="hidden" name="propertyId" value={propertyId} />
      <input type="hidden" name="currency" value={currency} />
      {plans.map((p) => {
        const wrong = state.problem?.ratePlanId === p.id;
        return (
          <fieldset key={p.id} className="min-w-0">
            <legend className={plans.length > 1 ? "mb-1.5 text-sm font-semibold" : "sr-only"}>
              {p.title}
            </legend>
            <input type="hidden" name="plan" value={p.id} />
            <div className="grid max-w-md grid-cols-2 gap-3">
              {(
                [
                  [
                    "floor",
                    t("lowest"),
                    t("lowestOf", { plan: p.title }),
                    p.lowest,
                    p.listingLowest,
                  ],
                  [
                    "ceiling",
                    t("highest"),
                    t("highestOf", { plan: p.title }),
                    p.highest,
                    p.listingHighest,
                  ],
                ] as const
              ).map(([kind, label, full, value, placeholder]) => (
                <label key={kind} className="flex flex-col gap-1.5 text-sm font-semibold">
                  {label}
                  <span className="relative">
                    <Input
                      name={`${kind}.${p.id}`}
                      inputMode="decimal"
                      autoComplete="off"
                      defaultValue={value}
                      placeholder={placeholder}
                      aria-label={full}
                      aria-invalid={wrong || undefined}
                      aria-describedby={wrong ? "limits-problem" : undefined}
                      className="pe-14 font-normal tabular-nums"
                      data-testid={`limit-${kind}`}
                    />
                    <span className="pointer-events-none absolute inset-y-0 end-3.5 flex items-center text-xs font-normal text-muted">
                      {currency}
                    </span>
                  </span>
                </label>
              ))}
            </div>
            {wrong ? (
              <p
                id="limits-problem"
                role="alert"
                className="mt-1.5 text-xs font-medium text-danger"
              >
                {t(state.problem!.kind === "order" ? "limitsOrder" : "limitsNumber")}
              </p>
            ) : null}
          </fieldset>
        );
      })}
      <div>
        <SubmitButton variant="secondary" testId="save-limits">
          {t("limitsSave")}
        </SubmitButton>
      </div>
    </KeptForm>
  );
}
