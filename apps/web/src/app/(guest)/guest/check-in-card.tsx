import { getLocale, getTranslations } from "next-intl/server";
import type { CheckInView } from "@pms/core";
import { stepLabel, type SayCheckIn } from "@/components/check-in-text";
import Link from "@/components/link";
import { buttonClasses, cn } from "@/components/ui";
import { dayInWords } from "@/lib/format";
import { Tile } from "./tile";

/**
 * How far the online check-in is (spec 10 §10.6a), first on the guest's page as long as there is
 * something to do; one quiet line once it is done.
 */
export async function CheckInCard({
  view,
  completedOn,
  held,
}: {
  view: CheckInView;
  completedOn: string | null;
  /** The door code waits for it. */
  held: boolean;
}) {
  const [t, locale] = await Promise.all([getTranslations("checkIn"), getLocale()]);
  const { steps, done } = view.progress;
  const finished = steps.filter((s) => s.done).length;
  if (done)
    return (
      <Tile title={t("title")} data-testid="check-in-card" data-done="true">
        <p className="text-[13px] text-success-soft-foreground" data-testid="precheckin-done">
          {completedOn
            ? t("card.doneOn", { date: dayInWords(completedOn, locale) })
            : t("done.all")}
        </p>
        <Link
          href="/guest/check-in"
          className="self-start text-[13px] font-semibold text-accent hover:underline"
        >
          {t("card.look")}
        </Link>
      </Tile>
    );
  return (
    <Tile
      title={t("title")}
      className="border-warning/40 bg-warning-soft/60"
      data-testid="check-in-card"
      data-done="false"
    >
      <p className="text-[13px] leading-relaxed text-muted">
        {held ? t("card.held") : t("card.hint")}
      </p>
      <ul className="flex flex-col gap-1.5 py-1 text-sm">
        {steps.map((s) => (
          <li key={s.step} className="flex items-center gap-2">
            <span
              aria-hidden="true"
              className={cn(
                "grid size-4.5 shrink-0 place-items-center rounded-full border text-[10px]",
                s.done
                  ? "border-accent bg-accent text-accent-foreground"
                  : "border-border-control bg-surface",
              )}
            >
              {s.done ? "✓" : ""}
            </span>
            <span className={s.done ? "text-muted" : "font-medium"}>
              {stepLabel(s.step, t as unknown as SayCheckIn)}
              {s.done ? <span className="sr-only"> ({t("stepDone")})</span> : null}
            </span>
          </li>
        ))}
      </ul>
      <Link
        href="/guest/check-in"
        className={cn(buttonClasses("primary", "md"), "self-start")}
        data-testid="open-check-in"
      >
        {finished > 0 ? t("card.go") : t("card.start")}
      </Link>
    </Tile>
  );
}
