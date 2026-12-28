import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { REMIND_AFTER_DAYS } from "@pms/core";
import { CopyButton } from "@/components/copy-button";
import { CopyField } from "@/components/copy-field";
import { Dots } from "@/components/dots";
import Link from "@/components/link";
import { Alert, Chip, ConfirmSubmit, SubmitButton } from "@/components/ui";
import { dayMonth, money } from "@/lib/format";
import { partOf } from "@/server/guard";
import {
  LINK_OUTCOMES,
  type LinkOutcome,
  type PaymentPanel,
  type PaymentRow,
  type StayRef,
} from "@/server/payment-links";
import { AskForm } from "./ask-form";
import { loadPaymentPanel, sendLinkAction, withdrawLinkAction } from "./payment-links.actions";

type Say = (key: string, values?: Record<string, string | number>) => string;

const summary =
  "inline-flex cursor-pointer list-none items-center text-sm font-semibold text-accent hover:underline";
const COLOUR = {
  open: "warning",
  planned: "default",
  failed: "danger",
  paid: "success",
  settled: "default",
} as const;

/**
 * Payments that were asked for, that a payment rule will ask for by itself, and a way to ask for
 * another one (spec 10 §10.4c; persona: reservations, finance, owner-operator). Whoever may put
 * nothing on a bill does not see it.
 */
export async function PaymentLinks({
  outcome,
  linkId,
  ...stay
}: StayRef & { outcome?: string; linkId?: string }) {
  const [panel, t, locale, messages] = await Promise.all([
    partOf(() => loadPaymentPanel(stay)),
    getTranslations("payLinks"),
    getLocale(),
    getMessages(),
  ]);
  if (!panel) return null;
  const news = LINK_OUTCOMES.find((x) => x === outcome) ?? null;
  const cur = (minor: number) => money(minor, panel.currency, locale);
  const name = new Intl.DisplayNames([locale], { type: "language" }).of(panel.language);
  return (
    <section
      id="payment-links"
      className="mt-1 border-t border-border py-3"
      data-testid="pay-links"
    >
      {news ? <News outcome={news} t={t} /> : null}
      {panel.rows.length > 0 ? (
        <>
          <h3 className="text-[13px] font-semibold text-muted">{t("title")}</h3>
          <ul className="mb-3 flex flex-col">
            {panel.rows.map((r) => (
              <Row
                key={r.id}
                r={r}
                stay={stay}
                panel={panel}
                fresh={news === "linked" && r.id === linkId}
                cur={cur}
                locale={locale}
                t={t}
              />
            ))}
          </ul>
        </>
      ) : null}
      {/* a new link changes what there is to ask for, so the form starts again */}
      <details key={`${String(panel.rows.length)}:${panel.rows[0]?.id ?? ""}`} className="group">
        <summary className={summary} data-testid="ask-payment">
          {t("ask")}
        </summary>
        <div className="mt-4 max-w-xl">
          {panel.no === "airbnb" ? (
            <p className="text-sm text-muted" data-testid="ask-airbnb">
              {t("airbnb")}{" "}
              <a
                href="https://www.airbnb.com/resolutions"
                target="_blank"
                rel="noreferrer"
                className="font-semibold text-accent hover:underline"
              >
                {t("airbnbOpen")}
              </a>
            </p>
          ) : panel.no === "no_payments" ? (
            <p className="text-sm text-muted" data-testid="ask-no-service">
              {t("noPayments")}{" "}
              <Link
                href="/settings/integrations"
                closed="gone"
                className="font-semibold text-accent hover:underline"
              >
                {t("connect")}
              </Link>
            </p>
          ) : (
            <NextIntlClientProvider locale={locale} messages={{ payLinks: messages.payLinks }}>
              <AskForm
                stay={stay}
                currency={panel.currency}
                open={panel.openMinor > 0 ? cur(panel.openMinor) : null}
                canWrite={panel.canWrite}
                text={panel.text}
                language={{ code: panel.language, name: name ?? panel.language }}
                remindAfter={REMIND_AFTER_DAYS}
              />
            </NextIntlClientProvider>
          )}
        </div>
      </details>
    </section>
  );
}

function News({ outcome, t }: { outcome: LinkOutcome; t: Say }) {
  const good = outcome !== "unsent" && outcome !== "paid";
  return (
    <Alert
      tone={good ? "success" : "warning"}
      className="mb-3"
      data-testid="pay-outcome"
      data-outcome={outcome}
    >
      {t(`outcome.${outcome}`)}
    </Alert>
  );
}

function Row({
  r,
  stay,
  panel,
  fresh,
  cur,
  locale,
  t,
}: {
  r: PaymentRow;
  stay: StayRef;
  panel: PaymentPanel;
  /** It was just made to be copied, so its address is shown. */
  fresh: boolean;
  cur: (minor: number) => string;
  locale: string;
  t: Say;
}) {
  const on = (key: string, date: string | null) =>
    date ? t(`line.${key}`, { date: dayMonth(date, locale) }) : null;
  const planned = panel.cardOnFile ? "plannedCard" : panel.no ? "plannedByHand" : "planned";
  const parts =
    r.state === "planned"
      ? [on(planned, r.dueOn)]
      : r.state === "failed" || r.state === "settled"
        ? [t(`line.${r.state}`)]
        : r.state === "paid"
          ? [on("paid", r.paidOn)]
          : [
              // a link that was opened was given to the guest, whoever did it
              on("sent", r.sentOn) ?? (r.openedOn ? null : t("line.made")),
              on("opened", r.openedOn),
              on("reminded", r.remindedOn),
              on("reminds", r.remindsOn),
            ];
  const hidden = (
    <>
      <input type="hidden" name="propertyId" value={stay.propertyId} />
      <input type="hidden" name="bookingId" value={stay.bookingId} />
      <input type="hidden" name="linkId" value={r.id} />
    </>
  );
  return (
    <li
      className="flex flex-col gap-2 border-b border-border/70 py-3 text-sm last:border-b-0"
      data-testid="pay-link"
      data-state={r.state}
      data-opened={r.openedOn ? "yes" : undefined}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p>
            {r.state === "settled" ? null : (
              <strong className="font-semibold tabular-nums">{cur(r.amountMinor)} </strong>
            )}
            <bdi>{r.what ?? t("all")}</bdi>
          </p>
          <p className="inline-block text-[13px] text-muted first-letter:uppercase">
            <Dots parts={parts} />
          </p>
        </div>
        <Chip color={COLOUR[r.state]}>
          {t(`state.${r.state === "open" && r.openedOn ? "opened" : r.state}`)}
        </Chip>
      </div>
      {fresh && r.url ? (
        <CopyField
          label={t("address")}
          value={r.url}
          copy={t("copy")}
          copied={t("copied")}
          testId="pay-address"
        />
      ) : null}
      {r.url ? (
        <div className="flex flex-wrap items-center gap-2">
          {fresh ? null : (
            <CopyButton
              value={r.url}
              label={t("copy")}
              copied={t("copied")}
              testId="copy-pay-link"
            />
          )}
          {panel.canWrite ? (
            <form action={sendLinkAction}>
              {hidden}
              <SubmitButton
                variant="secondary"
                size="sm"
                pendingLabel={t("sending")}
                testId="send-pay-link"
              >
                {t(r.sentOn ? "again" : "send")}
              </SubmitButton>
            </form>
          ) : null}
          <form action={withdrawLinkAction}>
            {hidden}
            <ConfirmSubmit
              variant="ghost"
              title={t("takeBackTitle")}
              body={t("takeBackBody")}
              confirmLabel={t("takeBackConfirm")}
              cancelLabel={t("keep")}
              testId="withdraw-pay-link"
            >
              {t("takeBack")}
            </ConfirmSubmit>
          </form>
        </div>
      ) : null}
    </li>
  );
}
