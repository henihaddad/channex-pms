import { TEMPLATE_VARIABLES } from "@pms/core";

/** `useTranslations("messageWords")`, on the server or in the browser. */
export type SayWords = (key: string, values?: Record<string, string | number>) => string;

const KNOWN = new Set(TEMPLATE_VARIABLES);

/** What a variable stands for, in the host's words; one we do not know keeps its own name. */
export const variableWords = (variable: string, t: SayWords): string =>
  KNOWN.has(variable) ? t(`variables.${variable}`) : `{{${variable}}}`;

/** Variables by what they are about, in the order in which they are offered. */
export const VARIABLE_GROUPS = ["guest", "booking", "access", "property", "guide", "stay"].map(
  (group) => ({
    group,
    variables: TEMPLATE_VARIABLES.filter(
      (v) =>
        v.startsWith(`${group}.`) ||
        // the Wi-Fi and the way in are written in the guide; the unit only has its name
        (group === "property" && v === "unit.name"),
    ),
  }),
);

/** Where somebody writes down what a listing does not say yet; null when no page has it. */
export function placeFor(variable: string, listingId: string): string | null {
  const [group, name = ""] = variable.split(".");
  if (group === "guide")
    return `/properties/${listingId}/guide?section=${name.replace(/_(name|password|phone)$/, "")}`;
  return group === "property" ? `/properties/${listingId}#settings` : null;
}
