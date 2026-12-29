import { getTranslations } from "next-intl/server";
import { reportWords, type AccountLanguage, type DateRange, type ReportPeriod } from "@pms/core";
import { NavSelect, QuerySelect } from "@/components/nav-select";
import { Button, DateInput } from "@/components/ui";
import type { Listing, Place } from "@/server/reports";

/**
 * Which days: a stretch by its name, or two days of one's own. Both are in the address, so what is
 * on the screen can be sent to somebody else.
 */
export async function PeriodFilter({
  preset,
  period,
  offered,
  to,
  path,
  keep,
  language,
  anyTime,
}: {
  preset: ReportPeriod | null;
  /** Null for any time, which only a page with `anyTime` knows. */
  period: DateRange | null;
  offered: readonly ReportPeriod[];
  /** Where a stretch leads; null writes the days that are shown out, to be changed. */
  to: (preset: ReportPeriod | null) => string;
  path: string;
  /** What else the address says, for the form with the two days. */
  keep: Record<string, string | null | undefined>;
  language: AccountLanguage;
  /** Where any time leads, on a page that lists everything as long as nobody asks for less. */
  anyTime?: string;
}) {
  const t = await getTranslations("reports");
  const { periods } = reportWords(language);
  // an address may name one that is not in the usual list
  const all = preset && !offered.includes(preset) ? [...offered, preset] : offered;
  return (
    <>
      <NavSelect
        label={t("period")}
        value={preset ?? (period ? "days" : "any")}
        options={[
          ...(anyTime ? [{ value: "any", label: t("anyTime"), href: anyTime }] : []),
          ...all.map((p) => ({ value: p, label: periods[p], href: to(p) })),
          { value: "days", label: t("otherDays"), href: to(null) },
        ]}
        className="min-w-0 flex-1 sm:w-44 sm:flex-none"
        testId="report-period"
      />
      {preset || !period ? null : (
        <form
          method="get"
          action={path}
          className="order-last col-span-2 flex w-full flex-wrap items-center gap-2 lg:order-none lg:w-auto"
        >
          {Object.entries(keep).map(([name, value]) =>
            value ? <input key={name} type="hidden" name={name} value={value} /> : null,
          )}
          <DateInput
            // another period starts the two fields afresh
            key={`from ${period.start.toString()}`}
            name="from"
            aria-label={t("from")}
            defaultValue={period.start.toString()}
            required
            className="min-w-0 flex-1 lg:w-40 lg:flex-none"
          />
          <DateInput
            key={`to ${period.end.toString()}`}
            name="to"
            aria-label={t("to")}
            defaultValue={period.end.minusDays(1).toString()}
            required
            className="min-w-0 flex-1 lg:w-40 lg:flex-none"
          />
          <Button type="submit" variant="secondary">
            {t("show")}
          </Button>
        </form>
      )}
    </>
  );
}

/** Which listing. One that was archived since is offered as long as the address names it. */
export async function PlaceFilter({
  listings,
  place: { property },
  language,
}: {
  listings: readonly Listing[];
  place: Place;
  language: AccountLanguage;
}) {
  const t = await getTranslations("reports");
  const known =
    property && !listings.some((l) => l.id === property.id) ? [...listings, property] : listings;
  if (known.length < 2) return null;
  return (
    <QuerySelect
      name="property"
      label={t("property")}
      value={property?.id ?? ""}
      options={[
        { value: "", label: reportWords(language).allProperties },
        ...known.map((l) => ({ value: l.id, label: l.title })),
      ]}
      className="min-w-0 flex-1 sm:w-56 sm:flex-none"
    />
  );
}
