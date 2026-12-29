import { useLocale, useTranslations } from "next-intl";
import type { SaidNo } from "@pms/db";
import { asWritten } from "@/lib/format";

/** Who said that they cannot do a clean, and why, the last one first (spec 08 CLN-5). */
export function WhoSaidNo({ said }: { said: readonly SaidNo[] }) {
  const t = useTranslations("today.cleaners");
  const locale = useLocale();
  return said.map((n) => (
    <span
      key={n.by}
      className="mt-1 line-clamp-3 block text-xs wrap-anywhere text-muted"
      data-testid="said-no"
    >
      {n.why
        ? t("saidNoWhy", { who: n.name ?? "", why: asWritten([n.why], locale) })
        : t("saidNo", { who: n.name ?? "" })}
    </span>
  ));
}
