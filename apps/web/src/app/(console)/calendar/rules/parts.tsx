import { getLocale, getTranslations } from "next-intl/server";
import type { PricingRule, RuleTemplate } from "@pms/core";
import type { YieldRunRecord } from "@pms/db";
import { Alert, Chip, SubmitButton } from "@/components/ui";
import { undoRunAction } from "./rules.actions";
import { actionWords, agoWords, type Say } from "./words";

/** Pieces the price rule pages share, drawn on the server. */

/** What a rule does, as chips: its price change, then its minimum stay. */
export async function RuleActionChips({
  rule,
}: {
  rule: Pick<PricingRule, "action" | "condition">;
}) {
  const [t, locale] = await Promise.all([getTranslations("priceRules"), getLocale()]);
  const a = actionWords(rule.action, rule.condition.kind, t as unknown as Say, locale);
  return (
    <span className="flex flex-wrap gap-1.5">
      <Chip className="tabular-nums">{a.price}</Chip>
      {a.stay ? <Chip>{a.stay}</Chip> : null}
    </span>
  );
}

type Bar = readonly [height: number, look: "own" | "rule" | "sold"];
const own = (n: number, height = 12): Bar[] => Array.from({ length: n }, () => [height, "own"]);
const rule = (n: number, height: number): Bar[] =>
  Array.from({ length: n }, () => [height, "rule"]);
const sold = (n: number, height = 12): Bar[] => Array.from({ length: n }, () => [height, "sold"]);
/** Each ready-made rule on sixteen made-up nights: grey is untouched, teal is what the rule prices. */
const GLYPHS: Record<RuleTemplate, Bar[]> = {
  weekend: [...own(3), ...rule(2, 20), ...own(5), ...rule(2, 20), ...own(4)],
  last_minute: [...rule(5, 7), ...own(11, 15)],
  filling_up: [...own(3), ...sold(5), ...rule(1, 21), ...sold(2), ...rule(1, 21), ...own(4)],
  quiet: [...rule(9, 8), ...own(7, 14)],
  season: [...own(4, 10), ...rule(8, 21), ...own(4, 10)],
  gap: [...sold(6, 14), ...rule(3, 9), ...sold(7, 14)],
  far_ahead: [...own(10, 11), ...rule(6, 17)],
};

export function TemplateGlyph({ template }: { template: RuleTemplate }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 112 24" className="h-6 w-28">
      {GLYPHS[template].map(([height, look], i) => (
        <rect
          key={i}
          x={i * 7}
          y={24 - height}
          width={5}
          height={height}
          rx={1}
          className={
            look === "rule"
              ? "fill-accent"
              : look === "own"
                ? "fill-border-control/45"
                : "fill-border"
          }
        />
      ))}
    </svg>
  );
}

/** What the last click did, from the address the action sent the browser to. */
export async function Notice({
  query,
  anyListingOn = true,
}: {
  query: Record<string, string | undefined>;
  /** False while every listing is off: then the next step is to switch one on. */
  anyListingOn?: boolean;
}) {
  if (!query.done && !query.undone) return null;
  const t = await getTranslations("priceRules.notice");
  const count = (key: string) => Math.max(0, Number.parseInt(query[key] ?? "0", 10) || 0);
  const [changed, suggested, later] = [count("changed"), count("suggested"), count("later")];
  const said = query.undone
    ? [t("undone")]
    : [
        t("saved"),
        ...(changed > 0 ? [t("changed", { n: changed })] : []),
        ...(suggested > 0 ? [t("suggested", { n: suggested })] : []),
        ...(later > 0 ? [t("later", { n: later })] : []),
        ...(!anyListingOn
          ? [t("switchOn")]
          : changed + suggested + later === 0
            ? [t("nothing")]
            : []),
      ];
  return (
    <Alert tone={anyListingOn ? "success" : "info"} data-testid="rules-notice">
      {said.join(" ")}
    </Alert>
  );
}

/** The latest runs of the rules, each of which can be taken back. */
export async function Runs({
  runs,
  back,
}: {
  runs: readonly YieldRunRecord[];
  /** On a listing's own page the title says nothing new, and undo comes back there. */
  back?: "listing";
}) {
  const [t, locale] = await Promise.all([getTranslations("priceRules"), getLocale()]);
  if (runs.length === 0) return <p className="text-sm text-muted">{t("runs.empty")}</p>;
  const now = new Date();
  return (
    <ul className="flex flex-col divide-y divide-border">
      {runs.map((r) => (
        <li key={r.id} className="flex items-start justify-between gap-3 py-3 first:pt-0 last:pb-0">
          <div className="min-w-0 text-sm">
            <p className="font-semibold">
              {back ? null : <span className="truncate-name block">{r.title}</span>}
              <span className={back ? undefined : "font-normal"}>
                {t("nightCount", { n: r.nights })}
              </span>
            </p>
            <p className="mt-0.5 text-xs text-muted">
              {[
                r.rules.length > 0 ? r.rules.map((x) => x.name).join(", ") : t("runs.ownPrices"),
                t(r.byPerson ? "runs.byYou" : "runs.byItself"),
                agoWords(r.at, now, locale),
              ].join(" · ")}
            </p>
          </div>
          {r.state === "undone" ? (
            <Chip size="sm">{t("runs.undone")}</Chip>
          ) : (
            <form action={undoRunAction}>
              <input type="hidden" name="operationId" value={r.id} />
              <input type="hidden" name="propertyId" value={r.propertyId} />
              {back ? <input type="hidden" name="back" value={back} /> : null}
              <SubmitButton variant="secondary" size="sm" testId="undo-run">
                {t("runs.undo")}
              </SubmitButton>
            </form>
          )}
        </li>
      ))}
    </ul>
  );
}
