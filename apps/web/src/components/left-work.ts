import { useFormatter, useTranslations } from "next-intl";
import type { LeftWork } from "@pms/db";

/** What was somebody's and needs somebody else now, in words; null when nothing did. */
export function useLeft(): (left: LeftWork) => string | null {
  const t = useTranslations("members.left");
  const format = useFormatter();
  return (left) => {
    const parts = (["cleans", "repairs", "conversations"] as const)
      .filter((k) => left[k] > 0)
      .map((k) => t(k, { count: left[k] }));
    return parts.length > 0 ? t("now", { work: format.list(parts) }) : null;
  };
}
