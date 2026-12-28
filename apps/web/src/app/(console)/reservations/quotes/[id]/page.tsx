import type { ReactNode } from "react";
import { getLocale, getTranslations } from "next-intl/server";
import { CopyField } from "@/components/copy-field";
import { Dots } from "@/components/dots";
import Link from "@/components/link";
import { QuoteSums } from "@/components/quote-sums";
import {
  Alert,
  AnchorButton,
  Card,
  ConfirmSubmit,
  LinkButton,
  PageHeader,
  Select,
  SubmitButton,
} from "@/components/ui";
import { money, stay } from "@/lib/format";
import { guard } from "@/server/guard";
import { QUOTE_OUTCOMES, type QuoteView } from "@/server/quotes";
import { quoteWords } from "../quote-words";
import {
  bookQuoteAction,
  extendQuoteAction,
  loadQuote,
  sendQuoteAction,
  withdrawQuoteAction,
} from "../quotes.actions";
import { StandingChip } from "../standing";

export async function generateMetadata() {
  const t = await getTranslations("quotes");
  return { title: t("one") };
}

type Say = (key: string, values?: Record<string, string | number>) => string;
const PROBLEMS = ["taken", "no_address", "paying", "accepted", "withdrawn", "ended", "dates"];

/**
 * One quote (spec 10 §10.5b): how it stands and what happened to it, what the guest gets, the
 * address, and what can still be done, down to booking it when they said yes on the telephone.
 */
export default async function QuotePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const [view, t, locale] = await Promise.all([
    guard(() => loadQuote({ id })),
    getTranslations("quotes"),
    getLocale(),
  ]);
  const { row: q, line } = view;
  const words = quoteWords(t, locale);
  const guest = line.guest || t("nobody");
  const done = QUOTE_OUTCOMES.find((x) => x === sp.done);
  const problem = PROBLEMS.find((x) => x === sp.problem);
  const until = words.moment(q.validUntil, q.timezone);
  const cur = (minor: number) => money(minor, q.quote.currency, locale);
  return (
    <div className="flex flex-col gap-5" data-testid="quote-page">
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-3">
            <span>{t("quoteFor", { guest })}</span>
            <StandingChip q={line} t={t} />
          </span>
        }
        description={
          <Dots
            parts={[
              line.home,
              stay(q.arrivalDate, q.departureDate, locale),
              words.people(q.adults, q.children),
            ]}
          />
        }
        tabs={false}
        crumb={[
          { href: "/reservations", label: t("reservations") },
          { href: "/reservations/quotes", label: t("title") },
          { label: guest },
        ]}
      />
      {done ? (
        <Alert tone="success" data-testid="quote-outcome" data-outcome={done}>
          {t(`outcome.${done}`, { guest: q.guest?.name ?? guest, until })}
        </Alert>
      ) : problem ? (
        <Alert data-testid="quote-problem" data-code={problem}>
          {t(`problems.${problem as "taken"}`)}
        </Alert>
      ) : null}
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
        <div className="flex min-w-0 flex-col gap-5">
          <Card title={t("page.stands")}>
            <p className="text-sm" data-testid="quote-stands">
              {t(stands(view), { guest: q.guest?.name ?? guest, until })}
            </p>
            <Story view={view} t={t} moment={(iso) => words.moment(iso, q.timezone)} />
          </Card>
          <Card title={t("page.gets")}>
            <QuoteSums
              quote={q.quote}
              listMinor={view.listMinor}
              words={words.sums(q.quote.nights)}
              money={cur}
            />
          </Card>
          {q.words ? (
            <Card title={t("page.words")}>
              <p
                className="text-sm leading-relaxed whitespace-pre-line [overflow-wrap:anywhere]"
                dir="auto"
              >
                {q.words}
              </p>
            </Card>
          ) : null}
        </div>
        <div className="flex min-w-0 flex-col gap-5">
          {view.url && line.standing !== "accepted" ? <Address view={view} t={t} /> : null}
          <Steps view={view} t={t} guest={q.guest?.name ?? guest} />
        </div>
      </div>
    </div>
  );
}

/** Which sentence says how it stands. */
function stands({ row: q, line }: QuoteView): string {
  if (line.standing !== "open") return `stands.${line.standing}`;
  if (q.hold?.paying) return "stands.paying";
  return line.kept ? "stands.kept" : "stands.onSale";
}

/** What happened to it, as it happened. */
function Story({
  view: { row: q },
  t,
  moment,
}: {
  view: QuoteView;
  t: Say;
  moment: (iso: string) => string;
}) {
  const steps: Array<[string, string | null]> = [
    ["made", q.createdAt],
    ["sent", q.sentAt],
    ["opened", q.seenAt],
    ["reminded", q.remindedAt],
    ["accepted", q.acceptedAt],
  ];
  return (
    <ol className="mt-4 flex flex-col gap-2 text-[13px] text-muted" data-testid="quote-story">
      {steps
        .filter((s): s is [string, string] => s[1] !== null)
        .map(([what, at]) => (
          <li key={what} className="flex items-baseline gap-2.5" data-step={what}>
            <span className="size-1.5 shrink-0 -translate-y-0.5 rounded-full bg-accent" />
            <span>
              {what === "made" && q.createdByName
                ? t("story.madeBy", { name: q.createdByName, when: moment(at) })
                : t(`story.${what}`, { when: moment(at) })}
            </span>
          </li>
        ))}
    </ol>
  );
}

const hidden = ({ row: q }: QuoteView): ReactNode => (
  <>
    <input type="hidden" name="quoteId" value={q.id} />
    <input type="hidden" name="propertyId" value={q.propertyId} />
  </>
);

/** The address, which stays the same whatever changes, and the ways to bring it to the guest. */
function Address({ view, t }: { view: QuoteView; t: Say }) {
  const { row: q, line, url } = view;
  const email = q.guest?.email;
  return (
    <Card title={t("page.link")} className="flex flex-col gap-4">
      <CopyField
        label={t("page.address")}
        value={url!}
        copy={t("page.copy")}
        copied={t("page.copied")}
        testId="quote-address"
      />
      <div className="flex flex-wrap gap-2">
        {email && line.standing === "open" ? (
          <form action={sendQuoteAction}>
            {hidden(view)}
            <SubmitButton
              variant="secondary"
              size="sm"
              pendingLabel={t("page.sending")}
              testId="send-quote"
            >
              {t("page.send")}
            </SubmitButton>
          </form>
        ) : null}
        <AnchorButton
          href={url!}
          target="_blank"
          rel="noreferrer"
          size="sm"
          data-testid="see-offer"
        >
          {t("page.see")}
        </AnchorButton>
      </div>
      <p className="text-[13px] text-muted">
        {email ? <bdi dir="ltr">{email}</bdi> : t("page.noAddress")}
      </p>
    </Card>
  );
}

const MORE = [1, 2, 3, 7];

/** What can still be done with it. */
function Steps({ view, t, guest }: { view: QuoteView; t: Say; guest: string }) {
  const { row: q, line } = view;
  const at = line.standing;
  if (at === "accepted")
    return q.bookingId ? (
      <LinkButton
        href={`/reservations/${q.bookingId}`}
        variant="primary"
        data-testid="quote-booking"
      >
        {t("toReservation")}
      </LinkButton>
    ) : null;
  if (q.hold?.paying) return null;
  return (
    <Card title={t("steps.title")} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <LinkButton
          href={`/reservations/quotes/${q.id}/change`}
          variant={at === "open" ? "secondary" : "primary"}
          fullWidth
          data-testid="change-quote"
        >
          {t(at === "gone" ? "steps.offerElse" : "steps.change")}
        </LinkButton>
        <p className="text-[13px] text-muted">{t("steps.changeHint")}</p>
      </div>
      {at === "open" || at === "ended" ? (
        <form action={extendQuoteAction} className="flex flex-wrap items-end gap-2">
          {hidden(view)}
          <Select
            name="days"
            label={t(at === "ended" ? "steps.again" : "steps.more")}
            defaultValue="2"
            options={MORE.map((n) => ({ value: String(n), label: t("form.days", { n }) }))}
            className="min-w-32 flex-1"
            testId="more-days"
          />
          <SubmitButton variant="secondary" pendingLabel={t("form.saving")} testId="extend-quote">
            {t("steps.give")}
          </SubmitButton>
        </form>
      ) : null}
      {at === "open" ? (
        <form action={bookQuoteAction} className="flex flex-col">
          {hidden(view)}
          <ConfirmSubmit
            variant="secondary"
            title={t("steps.bookTitle", { guest })}
            body={
              <span className="flex flex-col gap-3">
                <span>{t("steps.bookBody")}</span>
                {q.guest?.email ? (
                  <label className="flex items-start gap-3">
                    <input
                      type="checkbox"
                      name="mail"
                      value="1"
                      defaultChecked
                      className="mt-0.5 h-4.5 w-4.5 shrink-0 rounded-md border-border accent-accent"
                    />
                    <span>{t("steps.bookMail")}</span>
                  </label>
                ) : null}
              </span>
            }
            size="md"
            confirmLabel={t("steps.bookConfirm")}
            cancelLabel={t("steps.notYet")}
            pendingLabel={t("form.saving")}
            testId="book-quote"
          >
            {t("steps.book")}
          </ConfirmSubmit>
        </form>
      ) : null}
      {at === "open" || at === "gone" ? (
        <form action={withdrawQuoteAction} className="flex flex-col">
          {hidden(view)}
          <ConfirmSubmit
            variant="ghost"
            title={t("steps.backTitle")}
            body={t(line.kept ? "steps.backBodyKept" : "steps.backBody")}
            size="md"
            confirmLabel={t("steps.backConfirm")}
            cancelLabel={t("steps.keep")}
            testId="withdraw-quote"
          >
            {t("steps.back")}
          </ConfirmSubmit>
        </form>
      ) : null}
      {at === "ended" || at === "withdrawn" ? (
        <p className="text-[13px] text-muted">
          <Link
            href="/reservations/quotes/new"
            className="font-semibold text-accent hover:underline"
          >
            {t("new")}
          </Link>
        </p>
      ) : null}
    </Card>
  );
}
