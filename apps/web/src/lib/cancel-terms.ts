import type { CancellationPolicy } from "@pms/core";
import { percent } from "./format";

/** What cancelling costs, in one line for the host. `t` reads the texts under `cancelTerms`. */
export function cancelTerms(
  policy: CancellationPolicy,
  t: (key: string, values?: Record<string, string | number>) => string,
  locale: string,
): string {
  if (policy.type !== "flexible") return t(policy.type);
  return t("flexible", {
    days: policy.freeUntilDaysBefore,
    share: percent(policy.lateFeePercent, { ratio: false, locale }),
  });
}
