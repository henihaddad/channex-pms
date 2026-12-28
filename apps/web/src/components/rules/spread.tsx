"use client";

import { useTranslations } from "next-intl";
import type { BookingRules } from "@pms/core";
import { SpreadDialog } from "@/components/spread-dialog";
import type { RulePlace, RulesChange } from "./types";
import { RULE_PARTS, ruleList, withParts, type RulePart } from "./words";

/** The same rules for other places: each keeps the ones that are not ticked. */
export function SpreadRules({
  from,
  others,
  rules,
  onSave,
  ...dialog
}: {
  open: boolean;
  onClose: () => void;
  from: RulePlace;
  others: RulePlace[];
  rules: BookingRules;
  withThis: boolean;
  busy: boolean;
  failed: boolean;
  onSave: (changes: RulesChange[]) => void;
}) {
  const t = useTranslations("rulesPage");
  const w = (k: string, v?: Record<string, string | number>) => t(k, v);
  // a home rented whole has no second room to keep for direct guests, so nothing to say about it
  const rooms = from.rooms > 1 && others.some((p) => p.rooms > 1);
  const mine = (p: RulePlace, parts: ReadonlySet<RulePart>): ReadonlySet<RulePart> =>
    p.rooms > 1 ? parts : new Set([...parts].filter((k) => k !== "keep"));
  return (
    <SpreadDialog
      {...dialog}
      from={from.name}
      others={others}
      parts={RULE_PARTS.filter((k) => k !== "keep" || rooms).map((key) => ({
        key,
        label: t(`part.${key}`),
      }))}
      ticked={["notice", "window", "gap"]}
      has={(p, parts) => ruleList(p.rules, w, mine(p, parts)).join(" · ")}
      onSave={(places, parts) =>
        onSave(
          places.map((p) => ({
            propertyId: p.propertyId,
            rules: withParts(p.rules, rules, mine(p, parts)),
          })),
        )
      }
    />
  );
}
