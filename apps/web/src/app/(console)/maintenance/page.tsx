import { forbidden } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { addressLine } from "@pms/core";
import type { IssueRow } from "@pms/db";
import { Card, Chip, EmptyState, LinkButton, PageHeader } from "@/components/ui";
import Link from "@/components/link";
import { minorToDecimal } from "@/lib/amounts";
import { day, dotted, elapsed, exactMoney } from "@/lib/format";
import { currentAccess } from "@/server/access";
import { guard } from "@/server/guard";
import type { Repairs } from "@/server/maintenance";
import { MyJobForm, OfficeForm, ReopenForm, ReportForm, type RepairDraft } from "./issue-forms";
import { loadRepairs, loadReportable } from "./maintenance.actions";

export async function generateMetadata() {
  const t = await getTranslations("maintenance");
  return { title: t("title") };
}

const SEVERITY = { urgent: "danger", high: "warning", normal: "default", low: "default" } as const;
const STATE = {
  open: "warning",
  assigned: "info",
  in_progress: "info",
  closed: "success",
} as const;

/** What the page says about a repair, in the reader's words. */
async function words() {
  const [t, tb, tr, locale] = await Promise.all([
    getTranslations("maintenance"),
    getTranslations("operations.board"),
    getTranslations("members"),
    getLocale(),
  ]);
  const place = (i: IssueRow) => dotted(locale, i.propertyTitle, i.unitName);
  return {
    t,
    locale,
    place,
    state: (i: IssueRow) => tb(`issue.${i.state}`),
    who: (i: IssueRow) => i.assigneeName ?? i.vendor ?? t("give.none"),
    role: (key: string | null) => (key && tr.has(`roles.${key}`) ? tr(`roles.${key}`) : null),
    kind: (key: string) => (t.has(`kind.${key}`) ? t(`kind.${key}`) : key),
    reported: (i: IssueRow) => {
      const via = ["guest", "cleaner", "owner"].includes(i.reportedVia) ? i.reportedVia : "staff";
      return dotted(
        locale,
        tb(`via.${via}`),
        t("ago", { ago: elapsed(i.createdAt, new Date(), locale) }),
      );
    },
    /** Whether somebody opens the door; a hotel gives its rooms out late, so there we say less. */
    guests: (i: IssueRow) => {
      if (i.guestUntil) return t("guests.until", { day: day(i.guestUntil, locale) });
      if (!i.onePlace) return null;
      if (!i.nextArrival) return t("guests.empty");
      return i.arrivesToday
        ? t("guests.today")
        : t("guests.emptyUntil", { day: day(i.nextArrival, locale) });
    },
    cost: (i: IssueRow) =>
      i.costMinor === null ? null : exactMoney(i.costMinor, i.currency, locale),
    draft: (i: IssueRow): RepairDraft => ({
      id: i.id,
      place: place(i),
      stands: i.state === "in_progress" || i.state === "closed" ? i.state : "waiting",
      assigneeId: i.assigneeId,
      vendor: i.vendor,
      outcome: i.outcome,
      cost: minorToDecimal(i.costMinor, i.currency) ?? "",
      currency: i.currency,
      billed: i.ownerExpenseId !== null,
      agreed: i.owned ? i.ownerPaysRepairs : null,
      ownerPays: i.ownerPaysRepairs || i.rebillToOwner,
    }),
  };
}
type Words = Awaited<ReturnType<typeof words>>;

/** The form opens anew once anything about the repair changed, on what is true now. */
const asItIs = (d: RepairDraft) => JSON.stringify(d);

/**
 * Maintenance (spec 08 §8.8): what is broken where, who repairs it, what it cost and who pays.
 * Persona: the operations coordinator; the contractor, who sees their own jobs and no others; and
 * the reservations agent, who writes down what a guest says on the phone.
 */
export default async function MaintenancePage() {
  const access = await currentAccess();
  const reads = !access || access.own("maintenance:read");
  const reports = access?.can("maintenance:create") ?? false;
  if (!reads && !reports) forbidden();
  const [w, view, form] = await Promise.all([
    words(),
    reads ? guard(() => loadRepairs()) : null,
    reports ? guard(() => loadReportable()) : null,
  ]);
  const { t } = w;
  if (view?.mine) return <MyJobs w={w} issues={view.issues} />;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("title")}
        description={t(view ? "lead" : "leadReport")}
        actions={
          view && form ? (
            <LinkButton href="#report" variant="primary" className="lg:hidden">
              {t("report.title")}
            </LinkButton>
          ) : undefined
        }
      />
      <div
        className={
          view && form
            ? "grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_380px]"
            : "flex max-w-3xl flex-col gap-5"
        }
      >
        {view ? <Board w={w} view={view} /> : null}
        {form ? (
          <Card id="report" title={t("report.title")} className="scroll-mt-20">
            <ReportForm {...form} />
          </Card>
        ) : null}
      </div>
    </div>
  );
}

/** Everybody's repairs, for whoever gives them out or keeps the books. */
function Board({ w, view }: { w: Words; view: Repairs }) {
  const { t } = w;
  const people = view.people.map((p) => ({
    id: p.id,
    label: dotted(w.locale, p.name, w.role(p.roleKey)),
  }));
  const open = view.issues.filter((i) => i.state !== "closed");
  const done = view.issues.filter((i) => i.state === "closed");
  return (
    <div className="flex min-w-0 flex-col gap-5">
      <Card title={t("toDo")}>
        {open.length === 0 ? (
          <EmptyState title={t("none")} description={t("noneHint")} />
        ) : (
          <ul className="flex flex-col divide-y divide-border" data-testid="issues">
            {open.map((i) => (
              <Row key={i.id} w={w} issue={i}>
                {view.mayChange ? (
                  <OfficeForm key={asItIs(w.draft(i))} draft={w.draft(i)} people={people} />
                ) : null}
              </Row>
            ))}
          </ul>
        )}
      </Card>
      {done.length > 0 ? (
        <Card title={t("done")}>
          <ul className="flex flex-col divide-y divide-border" data-testid="issues-done">
            {done.map((i) => (
              <Row key={i.id} w={w} issue={i}>
                {view.mayChange ? <ReopenForm id={i.id} /> : null}
              </Row>
            ))}
          </ul>
        </Card>
      ) : null}
    </div>
  );
}

function Row({ w, issue: i, children }: { w: Words; issue: IssueRow; children: React.ReactNode }) {
  const { t, locale } = w;
  const cost = w.cost(i);
  return (
    <li
      className="flex flex-col gap-3 py-4 text-sm first:pt-0 last:pb-0"
      data-testid="issue"
      data-state={i.state}
    >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-64">
          <Title w={w} issue={i} />
          <p className="mt-1 wrap-anywhere">{i.description}</p>
          <p className="mt-1 text-xs text-muted">
            {dotted(
              locale,
              w.reported(i),
              w.kind(i.category),
              i.state === "closed" ? null : w.guests(i),
              i.blocksAvailability && i.state !== "closed" ? t("off") : null,
            )}
          </p>
          {i.outcome ? (
            <p className="mt-1 text-xs wrap-anywhere">
              <span className="font-semibold">{t("outcome")}</span> {i.outcome}
            </p>
          ) : null}
        </div>
        <div className="flex flex-col items-end gap-1 text-end">
          <Chip size="sm" color={STATE[i.state]}>
            {w.state(i)}
          </Chip>
          <span className="text-xs text-muted">{w.who(i)}</span>
          {cost ? (
            <span className="text-xs">
              <strong className="tabular-nums">{cost}</strong>
              {i.rebillToOwner ? <span className="text-muted"> · {t("pays.line")}</span> : null}
            </span>
          ) : null}
          {i.ownerExpenseId ? (
            <Link
              href="/owners/expenses"
              className="text-xs font-semibold text-accent hover:underline"
            >
              {t("pays.expense")}
            </Link>
          ) : null}
        </div>
      </div>
      <div className="empty:hidden">{children}</div>
    </li>
  );
}

function Title({ w, issue: i }: { w: Words; issue: IssueRow }) {
  return (
    <p className="flex flex-wrap items-center gap-2">
      <strong className="wrap-anywhere">{w.place(i)}</strong>
      {i.severity === "normal" ? null : (
        <Chip size="sm" color={SEVERITY[i.severity]}>
          {w.t(`severity.${i.severity}`)}
        </Chip>
      )}
    </p>
  );
}

/** The contractor's own page: where to go, what to do, whether somebody is in, and two buttons. */
function MyJobs({ w, issues }: { w: Words; issues: IssueRow[] }) {
  const { t, locale } = w;
  const open = issues.filter((i) => i.state !== "closed");
  const done = issues.filter((i) => i.state === "closed");
  return (
    <div className="flex max-w-3xl flex-col gap-5">
      <PageHeader title={t("mine.title")} description={t("mine.lead")} />
      {open.length === 0 ? (
        <Card>
          <EmptyState title={t("mine.none")} description={t("mine.noneHint")} />
        </Card>
      ) : (
        <ul className="flex flex-col gap-4" data-testid="my-jobs">
          {open.map((i) => {
            const address = addressLine(i.address);
            const guests = w.guests(i);
            return (
              <li
                key={i.id}
                className="flex flex-col gap-3 rounded-2xl border border-border bg-surface p-4 sm:p-5"
                data-testid="job"
                data-state={i.state}
              >
                <Title w={w} issue={i} />
                <p className="wrap-anywhere">{i.description}</p>
                {address ? (
                  <p className="text-sm">
                    <bdi>{address}</bdi>{" "}
                    <a
                      href={`https://maps.google.com/?q=${encodeURIComponent(address)}`}
                      className="font-semibold text-accent hover:underline"
                    >
                      {t("directions")}
                    </a>
                  </p>
                ) : null}
                <p className="text-sm text-muted">{dotted(locale, guests, w.reported(i))}</p>
                <MyJobForm key={asItIs(w.draft(i))} draft={w.draft(i)} />
              </li>
            );
          })}
        </ul>
      )}
      {done.length > 0 ? (
        <Card title={t("done")}>
          <ul className="flex flex-col divide-y divide-border">
            {done.map((i) => (
              <Row key={i.id} w={w} issue={i}>
                {null}
              </Row>
            ))}
          </ul>
        </Card>
      ) : null}
    </div>
  );
}
