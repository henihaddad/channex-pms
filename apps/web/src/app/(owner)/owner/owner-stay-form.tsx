"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { Alert, DateInput, Field, Select, SubmitButton } from "@/components/ui";
import { ownerStayAction, type OwnerStayState } from "./portal.actions";

/** A home as the form sends it: the listing decides who may, the unit is what gets closed. */
export interface HomeChoice {
  id: string;
  propertyId: string;
  title: string;
}
const choiceOf = (h: HomeChoice): string => `${h.propertyId}~${h.id}`;

export const useOwnerStay = () => useActionState<OwnerStayState, FormData>(ownerStayAction, {});

/**
 * Nights an owner keeps for themselves (PORT-3; persona: the owner). They name the first and the last
 * night, the way they think of a stay. What cannot be is said in a sentence above the button, with
 * everything that was typed still there; what worked is said as well.
 */
export function OwnerStayForm({
  homes,
  home,
  min,
  picked,
  stay,
  hint,
  withNote = false,
}: {
  homes: HomeChoice[];
  /** The home shown beside the form; otherwise it asks which one. */
  home?: HomeChoice;
  /** The first night that can be kept (today). */
  min: string;
  /** Nights picked on the calendar. */
  picked?: { from: string; to: string } | null;
  /** The answer, when the calendar beside the form shows it too. */
  stay?: ReturnType<typeof useOwnerStay>;
  hint?: string;
  withNote?: boolean;
}) {
  const t = useTranslations("owner");
  const own = useOwnerStay();
  const [state, action] = stay ?? own;
  const v = state.values ?? {};
  const first = home ?? homes[0];
  return (
    <form
      id="owner-stay"
      action={action}
      className="flex flex-col gap-3 text-sm"
      data-testid="owner-stay-form"
    >
      {home || homes.length < 2 ? (
        <input type="hidden" name="home" value={first ? choiceOf(first) : ""} />
      ) : (
        <Select
          label={t("property")}
          name="home"
          defaultValue={v.home}
          options={homes.map((h) => ({ value: choiceOf(h), label: h.title }))}
        />
      )}
      <div className="grid grid-cols-2 gap-2">
        <DateInput
          key={`a${picked?.from ?? ""}`}
          label={t("firstNight")}
          name="dateFrom"
          required
          min={min}
          defaultValue={picked?.from ?? v.dateFrom}
        />
        <DateInput
          key={`b${picked?.to ?? ""}`}
          label={t("lastNight")}
          name="lastNight"
          required
          min={min}
          defaultValue={picked?.to ?? v.lastNight}
        />
      </div>
      {withNote ? (
        <Field label={t("note")} name="note" required={false} defaultValue={v.note} />
      ) : null}
      {state.error || state.done ? (
        <Alert className={stay && "max-lg:hidden"} tone={state.error ? "error" : "success"}>
          {state.error ?? state.done}
        </Alert>
      ) : null}
      <SubmitButton size="lg" fullWidth testId="block-owner-stay" pendingLabel={t("blocking")}>
        {t("block")}
      </SubmitButton>
      {hint ? <p className="text-xs text-muted">{hint}</p> : null}
    </form>
  );
}
