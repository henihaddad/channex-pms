import type { ReactNode } from "react";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { forbidden } from "next/navigation";
import { addressLine, repairStep } from "@pms/core";
import { homeName } from "@pms/jobs";
import { Dots } from "@/components/dots";
import Link from "@/components/link";
import {
  buttonClasses,
  Card,
  Chip,
  cn,
  EmptyState,
  PageHeader,
  SubmitButton,
} from "@/components/ui";
import { minorToDecimal } from "@/lib/amounts";
import { opens } from "@/lib/console-map";
import { day, money } from "@/lib/format";
import { partOf } from "@/server/guard";
import type { RepairCard, RepairsDesk } from "@/server/maintenance";
import { myButtons, myRights } from "@/server/my-rights";
import { CleanPhotos } from "../operations/cleans/photos";
import { cancelBlockAction } from "../operations/operations.actions";
import { loadRepairPlaces, loadRepairs } from "./maintenance.actions";
import { MyRepairForm, RepairForm, RepairsSaid, type Choice } from "./repair-form";
import { ReportForm } from "./report-form";

export async function generateMetadata() {
  const t = await getTranslations("repairs");
  return { title: t("title") };
}

const SEVERITIES = ["low", "normal", "high", "urgent"] as const;
type T = Awaited<ReturnType<typeof getTranslations<"repairs">>>;

/**
 * Repairs (spec 08 §8.8). Personas: the operations coordinator, who gives them out and decides who pays;
 * the maintenance technician, who sees their own, where it is and when nobody sleeps there; and
 * whoever at the desk hears of a problem and only writes it down.
 */
export default async function MaintenancePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const done = (await searchParams).view === "done";
  const [t, to, locale, messages, desk, places, rights, can] = await Promise.all([
    getTranslations("repairs"),
    getTranslations("operations"),
    getLocale(),
    getMessages(),
    partOf(() => loadRepairs({ done })),
    partOf(() => loadRepairPlaces()),
    myRights(),
    myButtons(),
  ]);
  if (!desk && !places) forbidden();
  const people = (of: RepairsDesk["people"]): Choice[] | null =>
    of?.map((p) => ({ value: p.id, label: p.name })) ?? null;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("title")}
        description={t(!desk ? "leadReport" : desk.mine ? "leadMine" : "lead")}
        // for a technician this is the front page, and the phone's own header says so
        titleOnPhone={!desk?.mine}
        actions={
          desk && places ? (
            <a href="#report" className={cn(buttonClasses("secondary", "sm"), "lg:hidden")}>
              {t("reportTitle")}
            </a>
          ) : undefined
        }
      />
      <NextIntlClientProvider locale={locale} messages={{ repairs: messages.repairs }}>
        <div
          className={cn(
            "grid grid-cols-[minmax(0,1fr)] items-start gap-5",
            desk && places && "lg:grid-cols-[minmax(0,1.9fr)_minmax(290px,1fr)]",
          )}
        >
          {desk ? (
            <Card>
              <nav className="mb-2 flex flex-wrap gap-2" aria-label={t("title")}>
                {([false, true] as const).map((d) => (
                  <Link
                    key={String(d)}
                    href={d ? "/maintenance?view=done" : "/maintenance"}
                    aria-current={d === done ? "page" : undefined}
                    className={cn(
                      "inline-flex min-h-9 items-center rounded-full border px-3 text-sm pointer-coarse:min-h-11",
                      d === done
                        ? "border-accent bg-selected font-semibold"
                        : "border-border-control hover:bg-surface-secondary",
                    )}
                  >
                    {d ? t("done", { n: desk.counts.done }) : t("todo", { n: desk.counts.todo })}
                  </Link>
                ))}
              </nav>
              <RepairsSaid key={String(done)}>
                {desk.repairs.length === 0 ? (
                  <EmptyState
                    title={t(done ? "noneDone" : desk.mine ? "noneMine" : "none")}
                    description={done || desk.mine ? undefined : t("noneHint")}
                  />
                ) : null}
                <ul data-testid="repairs">
                  {desk.repairs.map((r) => (
                    <Repair
                      key={r.id}
                      r={r}
                      t={t}
                      locale={locale}
                      today={desk.today}
                      mine={desk.mine}
                      people={people(desk.people)}
                      severity={to(
                        `severity.${SEVERITIES.find((s) => s === r.severity) ?? "normal"}`,
                      )}
                      reopen={can(cancelBlockAction)}
                      expenses={opens(rights, "/owners/expenses")}
                    />
                  ))}
                </ul>
              </RepairsSaid>
            </Card>
          ) : null}
          {places && places.homes.length > 0 ? (
            <Card
              title={t("reportTitle")}
              id="report"
              className={cn("scroll-mt-24", !desk && "max-w-xl")}
            >
              <ReportForm
                homes={places.homes.map((h) => ({
                  value: h.value,
                  label: h.whole ? t("wholeOf", { home: h.name }) : h.name,
                }))}
                severities={SEVERITIES.map((s) => ({ value: s, label: to(`severity.${s}`) }))}
                people={people(places.people)}
                mayClose={places.mayClose}
              />
            </Card>
          ) : null}
        </div>
      </NextIntlClientProvider>
    </div>
  );
}

function Repair({
  r,
  t,
  locale,
  today,
  mine,
  people,
  severity,
  reopen,
  expenses,
}: {
  r: RepairCard;
  t: T;
  locale: string;
  today: string;
  mine: boolean;
  people: Choice[] | null;
  severity: string;
  reopen: boolean;
  expenses: boolean;
}) {
  const home =
    r.unitId || r.oneUnit
      ? homeName({
          propertyTitle: r.propertyTitle,
          unitName: r.unitName ?? "",
          oneUnit: r.oneUnit,
        })
      : t("wholeOf", { home: r.propertyTitle });
  const on = (iso: string) => day(iso.slice(0, 10), locale);
  const who = r.assigneeName ?? r.vendor;
  const [chip, color] =
    r.state === "closed"
      ? ([t("steps.closed"), "success"] as const)
      : r.state === "in_progress"
        ? ([t("steps.in_progress"), "accent"] as const)
        : who
          ? ([mine ? t("steps.todo") : t("with", { name: who }), "default"] as const)
          : ([t("withNobody"), "warning"] as const);
  const via = (["guest", "cleaner", "owner"] as const).find((v) => v === r.reportedVia) ?? "staff";
  const where = addressLine(r.address);
  const billed = r.bill !== null && r.bill !== "rejected";
  const owner = r.owner?.name ?? t("theOwner");
  const paid = whoPays(r, t, locale, people !== null, owner);
  const repair = {
    id: r.id,
    home,
    step: repairStep(r.state),
    cost: billed ? null : minorToDecimal(r.costMinor, r.currency),
    currency: r.currency,
    offSale: r.closedNights ? on(r.closedNights.until) : null,
  };
  return (
    <li
      className="flex flex-col gap-3 border-t border-border py-4 text-sm first:border-t-0"
      data-testid="repair"
      data-state={r.state}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <p className="font-semibold text-foreground">
            <bdi>{home}</bdi>
          </p>
          <p className="whitespace-pre-line" dir="auto">
            {r.description}
          </p>
          <p className="text-xs text-muted">
            <Dots
              parts={[
                `${t(`via.${via}`)}, ${on(r.createdAt)}`,
                r.category === "general" ? null : r.category,
                r.state === "in_progress" && !mine ? who : null,
                r.closedAt ? t("doneOn", { date: on(r.closedAt) }) : null,
              ]}
            />
          </p>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1.5">
          <Chip size="sm" color={color}>
            {chip}
          </Chip>
          {r.severity === "urgent" || r.severity === "high" ? (
            <Chip size="sm" color={r.severity === "urgent" ? "danger" : "warning"}>
              {severity}
            </Chip>
          ) : null}
        </div>
      </div>
      <CleanPhotos of={r.photos.filter((src) => src.startsWith("/"))} />
      {r.empty ? <p data-testid="when-empty">{whenEmpty(r.empty, today, t, on)}</p> : null}
      {mine && where ? (
        <p className="flex flex-wrap gap-x-2">
          <span dir="auto">{where}</span>
          <a
            href={`https://www.openstreetmap.org/search?query=${encodeURIComponent(where)}`}
            target="_blank"
            rel="noopener noreferrer"
            className="font-semibold text-accent hover:underline"
          >
            {t("map")}
          </a>
        </p>
      ) : null}
      {r.closedNights ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>{t("offSale", { date: on(r.closedNights.until) })}</span>
          {reopen ? (
            <form action={cancelBlockAction}>
              <input type="hidden" name="blockId" value={r.closedNights.blockId} />
              <SubmitButton size="sm" variant="ghost" testId="reopen-nights">
                {t("backOnSale")}
              </SubmitButton>
            </form>
          ) : null}
        </div>
      ) : null}
      {paid ? (
        <p data-testid="repair-money" data-bill={r.bill ?? "none"}>
          {paid}{" "}
          {expenses && billed ? (
            <Link href="/owners/expenses" className="font-semibold text-accent hover:underline">
              {t("toExpenses")}
            </Link>
          ) : null}
        </p>
      ) : null}
      {mine ? (
        r.state === "closed" ? (
          <Change label={t("change")}>
            <MyRepairForm repair={repair} />
          </Change>
        ) : (
          <MyRepairForm repair={repair} />
        )
      ) : people ? (
        <Change label={t(r.state === "open" ? "give" : "change")}>
          <RepairForm
            repair={repair}
            assigneeId={r.assigneeId}
            people={people}
            vendor={r.vendor}
            bill={r.owner?.pays ? { owner, on: r.rebillToOwner } : null}
          />
        </Change>
      ) : null}
    </li>
  );
}

/** The list is for looking through; what can be changed opens where it stands. */
function Change({ label, children }: { label: string; children: ReactNode }) {
  return (
    <details>
      <summary
        className={cn(
          buttonClasses("secondary", "sm"),
          "list-none [&::-webkit-details-marker]:hidden",
        )}
        data-testid="change-repair"
      >
        {label}
      </summary>
      <div className="mt-4 max-w-xl">{children}</div>
    </details>
  );
}

/** When somebody can go there without a guest in the way. */
function whenEmpty(
  e: NonNullable<RepairCard["empty"]>,
  today: string,
  t: T,
  on: (iso: string) => string,
): string {
  if (e.from <= today) return e.to ? t("emptyUntil", { date: on(e.to) }) : t("nobodyBooked");
  return e.to
    ? t("guestsThen", { from: on(e.from), to: on(e.to) })
    : t("guestsUntil", { date: on(e.from) });
}

/** What it cost and whose that is, as far as it is known. */
function whoPays(
  r: RepairCard,
  t: T,
  locale: string,
  gives: boolean,
  owner: string,
): string | null {
  const amount = r.costMinor ? money(r.costMinor, r.currency, locale) : null;
  if (gives && r.bill === "rejected") return t("bill.rejected", { owner });
  if (gives && r.bill) return t(`bill.${r.bill}`, { owner, amount: amount ?? "" });
  if (r.owner && !r.owner.pays) return t("yours", { owner });
  return r.state === "closed" && amount ? t("costWas", { amount }) : null;
}
