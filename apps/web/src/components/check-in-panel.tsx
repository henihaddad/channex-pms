"use client";

import { useState, useTransition } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { CheckInStep } from "@pms/core";
import {
  letInAction,
  markReportedAction,
  unmarkReportedAction,
  type Outcome,
} from "@/app/(console)/reservations/check-in/check-in.actions";
import { AskCheckIn } from "@/components/ask-check-in";
import { dueText, whenText, type SayDesk } from "@/components/check-in-desk-text";
import { AUTHORITY_NAMES, stepLabel, type SayCheckIn } from "@/components/check-in-text";
import { May, useMay } from "@/components/doors";
import Link from "@/components/link";
import { MissingGuests } from "@/components/missing-guests";
import {
  Alert,
  AnchorButton,
  announce,
  Button,
  Card,
  Chip,
  cn,
  ConfirmSubmit,
} from "@/components/ui";
import type { CheckInPanel } from "@/server/check-in-desk";

/**
 * The online check-in of one stay (spec 10 §10.6a): how far the guest is, what is missing, why
 * the door code waits and how to let them in anyway, and what the authority still has to hear.
 * The same card beside the reservation and beside the conversation; it never shows an answer.
 */
export function CheckInCard({ panel: p, bare = false }: { panel: CheckInPanel; bare?: boolean }) {
  const t = useTranslations("checkInDesk.card");
  const say = useTranslations("checkInDesk") as unknown as SayDesk;
  const steps = useTranslations("checkIn") as unknown as SayCheckIn;
  const locale = useLocale();
  const [failed, setFailed] = useState(false);
  const when = (at: string) => whenText(at, p.now, p.timezone, say, locale);

  const about = (step: CheckInStep): string | null => {
    if (step === "arrival")
      return p.arrivalTime
        ? t("arrivesAt", { time: p.arrivalTime })
        : p.arrivalUnknown
          ? t("noTimeYet")
          : null;
    if (step === "guests")
      return say("kpi.of", { n: p.people.filter((g) => g.complete).length, of: p.coming });
    return p.agreement?.current ? t("signed", { when: when(p.agreement.signedAt) }) : null;
  };
  const letIn = async (yes: boolean) => {
    const r = await letInAction({
      propertyId: p.propertyId,
      bookingId: p.bookingId,
      yes,
    }).catch(() => null);
    setFailed(!r?.ok);
  };
  const left = p.steps.filter((s) => !s.done).length;

  const body = (
    <div
      className="flex flex-col gap-4 text-sm"
      data-testid="stay-check-in"
      data-done={p.done}
      data-held={p.held}
    >
      {p.forgotten ? (
        <p className="text-muted">{t("forgotten")}</p>
      ) : p.steps.length === 0 ? (
        <p className="text-muted">{t("nothing")}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {p.steps.map((s) => {
            const more = about(s.step);
            return (
              <li key={s.step} className="flex gap-2.5" data-step={s.step} data-done={s.done}>
                <span
                  aria-hidden="true"
                  className={cn(
                    "mt-0.5 grid size-4.5 shrink-0 place-items-center rounded-full text-[11px] font-bold",
                    s.done
                      ? "bg-success-soft text-success-soft-foreground"
                      : "border border-border-control",
                  )}
                >
                  {s.done ? "✓" : null}
                </span>
                <span className="min-w-0">
                  <span className="font-semibold">{stepLabel(s.step, steps)}</span>
                  <span className="sr-only">
                    {" "}
                    ({s.done ? say("arrivals.stepDone") : say("arrivals.stepOpen")})
                  </span>
                  {more ? <span className="text-muted"> · {more}</span> : null}
                  {s.step === "guests" ? (
                    <MissingGuests missing={p.missing} most={6} t={say} className="mt-1" />
                  ) : null}
                  {s.step === "rules" && p.agreement && !p.agreement.current ? (
                    <span className="block text-xs text-muted">{t("signedBefore")}</span>
                  ) : null}
                </span>
              </li>
            );
          })}
        </ul>
      )}

      {p.leftOut.length > 0 && !p.forgotten ? (
        <p className="text-xs text-muted" data-testid="left-out">
          {t("leftOut")} {p.leftOut.map((l) => t(`leftOutWhat.${l}`)).join(say("comma"))}.
        </p>
      ) : null}

      {p.preferences ? (
        <div>
          <p className="text-xs font-semibold text-muted">{t("wishes")}</p>
          <p dir="auto" className="mt-0.5 break-words whitespace-pre-line">
            {p.preferences}
          </p>
        </div>
      ) : null}

      {p.held ? (
        <div className="flex flex-col items-start gap-2.5 rounded-control bg-warning-soft px-3.5 py-3 text-warning-soft-foreground">
          <p>{t("held")}</p>
          <May do="booking:modify">
            <form action={() => letIn(true)}>
              <ConfirmSubmit
                variant="secondary"
                size="sm"
                title={t("letInTitle")}
                body={t("letInBody", { guest: p.guestName })}
                confirmLabel={t("letInConfirm")}
                cancelLabel={t("letInCancel")}
                testId="let-in"
              >
                {t("letIn")}
              </ConfirmSubmit>
            </form>
          </May>
        </div>
      ) : p.released && !p.done && !p.forgotten ? (
        <form
          action={() => letIn(false)}
          className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted"
        >
          {t("released")}
          <May do="booking:modify">
            <Button type="submit" variant="ghost" size="sm" data-testid="wait-again">
              {t("waitAgain")}
            </Button>
          </May>
        </form>
      ) : null}
      {failed ? <Alert>{t("failed")}</Alert> : null}

      {p.filing ? <Filing panel={p} filing={p.filing} /> : null}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 empty:hidden">
        {p.ask ? (
          <AskCheckIn
            guests={[
              {
                bookingId: p.bookingId,
                guestName: p.guestName,
                ask: p.ask,
                first: p.linkSentAt === null,
              },
            ]}
            testId="ask-guest"
          />
        ) : p.askNot === "channel" || p.askNot === "no_address" ? (
          <span className="text-xs text-muted">{say(`arrivals.not.${p.askNot}`)}</span>
        ) : null}
        {p.linkSentAt && !p.done ? (
          <span className="text-xs text-muted" data-testid="link-sent">
            {say("arrivals.linkSent", { when: when(p.linkSentAt) })}
          </span>
        ) : null}
      </div>
      {p.people.length > 0 || p.agreement ? (
        <Link
          href={`/print/check-in/${p.bookingId}?listing=${p.propertyId}`}
          closed="gone"
          className="w-fit text-[13px] font-semibold text-accent hover:underline"
          data-testid="open-sheets"
        >
          {t("sheets")}
        </Link>
      ) : null}
    </div>
  );
  if (bare) return body;
  return (
    <Card
      id="check-in"
      title={t("title")}
      actions={
        p.steps.length === 0 || p.forgotten ? null : p.done ? (
          <Chip size="sm" color="success">
            {say("arrivals.done")}
          </Chip>
        ) : (
          <Chip size="sm" color="warning">
            {say("kpi.toDo", { n: left })}
          </Chip>
        )
      }
    >
      {body}
    </Card>
  );
}

const TONE = {
  late: "danger",
  changed: "warning",
  open: "success",
  answers: "default",
  later: "default",
  form: "success",
  filed: "success",
  nobody: "default",
} as const;

/** Where this stay is with the authority; the file itself is made on the board, with the others. */
function Filing({
  panel: p,
  filing: f,
}: {
  panel: CheckInPanel;
  filing: NonNullable<CheckInPanel["filing"]>;
}) {
  const t = useTranslations("checkInDesk.report");
  const say = useTranslations("checkInDesk") as unknown as SayDesk;
  const locale = useLocale();
  const [failed, setFailed] = useState(false);
  const [busy, start] = useTransition();
  const may = useMay()("booking:modify");
  if (!p.authority) return null;
  const run = (work: () => Promise<Outcome>, done: string) =>
    start(async () => {
      const r = await work().catch(() => null);
      setFailed(!r?.ok);
      announce(r?.ok ? done : t("failed"));
    });
  const ready = p.missing.length === 0;
  const paper = p.authority === "police_form";
  const toSend = ready && ["open", "late", "changed"].includes(f.state);
  return (
    <section
      className="flex flex-col gap-2 border-t border-border pt-4"
      aria-label={AUTHORITY_NAMES[p.authority]}
      data-testid="stay-registration"
      data-state={f.state}
    >
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <strong className="font-semibold">{AUTHORITY_NAMES[p.authority]}</strong>
        <Chip size="sm" color={TONE[f.state]}>
          {t(`states.${f.state}`)}
        </Chip>
        <span className="text-xs text-muted">
          {f.state === "filed" && f.sent
            ? [whenText(f.sent.at, p.now, p.timezone, say, locale), f.sent.by]
                .filter(Boolean)
                .join(" · ")
            : [
                ready ? t("people", { n: f.people }) : null,
                f.state === "later" && f.from
                  ? t("from", { when: whenText(f.from, p.now, p.timezone, say, locale) })
                  : f.due
                    ? t(f.due <= p.now ? "wasDue" : "by", {
                        when: dueText(f.due, p.timezone, say, locale),
                      })
                    : null,
              ]
                .filter(Boolean)
                .join(" · ")}
        </span>
      </p>
      <div className="flex flex-wrap items-center gap-2 empty:hidden">
        {toSend ? (
          <AnchorButton href="/reservations/check-in#to-report" size="sm">
            {t("title")}
          </AnchorButton>
        ) : null}
        {may && (toSend || (paper && f.state === "form" && ready)) ? (
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() =>
              run(
                () =>
                  markReportedAction({
                    stays: [{ bookingId: p.bookingId, fingerprint: f.fingerprint }],
                    number: null,
                  }),
                t("marked", { n: 1 }),
              )
            }
            data-testid="mark-one"
          >
            {t(paper ? "kept" : "mark")}
          </Button>
        ) : null}
        {may && f.state === "filed" ? (
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() =>
              run(
                () => unmarkReportedAction({ propertyId: p.propertyId, bookingId: p.bookingId }),
                t("unmarked"),
              )
            }
            aria-label={t("undoName", { guest: p.guestName })}
            data-testid="undo-sent"
          >
            {t("undo")}
          </Button>
        ) : null}
      </div>
      {failed ? <Alert>{t("failed")}</Alert> : null}
    </section>
  );
}
