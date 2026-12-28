import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { AskCheckIn } from "@/components/ask-check-in";
import { dueText, type SayDesk } from "@/components/check-in-desk-text";
import { AUTHORITY_NAMES } from "@/components/check-in-text";
import { WhenOpen } from "@/components/doors";
import Link from "@/components/link";
import { Alert, Card, cn, LinkButton, PageHeader, Stat } from "@/components/ui";
import { DESK_DAYS } from "@/server/check-in-desk";
import { guard } from "@/server/guard";
import { Arrivals } from "./arrivals";
import { loadCheckInBoard, type CheckInBoard } from "./check-in.actions";
import { ToReport } from "./to-report";

export async function generateMetadata() {
  const t = await getTranslations("checkInDesk");
  return { title: t("title") };
}

const SETTINGS = "/reservations/check-in/settings";

/**
 * The online check-in from the host's side (spec 10 §10.6a; personas: the reservations agent
 * and the owner-operator): what an authority has to hear of and by when, then who arrives in the
 * next seven days, what each of them still has to answer, and one button to ask.
 */
export default async function CheckInPage() {
  const [b, t, locale, messages] = await Promise.all([
    guard(() => loadCheckInBoard()),
    getTranslations("checkInDesk"),
    getLocale(),
    getMessages(),
  ]);
  const say = t as unknown as SayDesk;
  const asked = b.arrivals.filter((r) => r.steps.length > 0);
  const done = asked.filter((r) => r.done).length;
  const today = b.arrivals.filter((r) => r.arrivalDate === b.today).length;
  const report = filings(b);
  const messagesOn = b.messages.invite?.on === true || b.messages.remind?.on === true;
  const toAsk = b.arrivals.filter((r) => r.ask !== null && b.toAsk.includes(r.bookingId));
  const registers = b.units.length > 0 || b.noCountry.length > 0;
  return (
    <div className="flex flex-col gap-5" data-testid="check-in-board">
      <PageHeader
        title={t("title")}
        description={t("lead")}
        actions={
          <>
            {b.hasHotel ? (
              <LinkButton href="/front-desk" size="sm">
                {t("frontDesk")}
              </LinkButton>
            ) : null}
            <LinkButton href={SETTINGS} size="sm" data-testid="check-in-settings">
              {t("settings")}
            </LinkButton>
          </>
        }
      />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          label={t("kpi.arrivals", { days: DESK_DAYS })}
          value={b.arrivals.length}
          hint={today > 0 ? t("kpi.today", { n: today }) : t("kpi.noneToday")}
          testId="kpi-arrivals"
        />
        <Stat
          label={t("kpi.done")}
          value={asked.length === 0 ? "—" : t("kpi.of", { n: done, of: asked.length })}
          hint={
            asked.length === 0
              ? t("kpi.nobodyAsked")
              : done === asked.length
                ? t("kpi.allDone")
                : t("kpi.toDo", { n: asked.length - done })
          }
          testId="kpi-forms"
        />
        {registers || b.couldRegister.length === 0 ? (
          <Stat
            label={t("kpi.report")}
            value={
              <span className={cn(report.late > 0 && "text-danger")}>
                {registers ? report.now : "—"}
              </span>
            }
            hint={
              report.late > 0
                ? t("kpi.late", { n: report.late })
                : report.next
                  ? t("kpi.next", {
                      when: dueText(report.next.due, report.next.timezone, say, locale),
                    })
                  : registers
                    ? t("kpi.nothingDue")
                    : t("kpi.noLaw")
            }
            {...(registers ? { href: "#to-report" } : {})}
            testId="kpi-report"
          />
        ) : (
          <Stat
            label={t("kpi.report")}
            value={t("kpi.off")}
            hint={t("kpi.switchOn")}
            href={`${SETTINGS}#register`}
            testId="kpi-report"
          />
        )}
        <Stat
          label={t("kpi.messages")}
          value={t(messagesOn ? "kpi.on" : "kpi.off")}
          hint={t(messagesOn ? "kpi.messagesOn" : "kpi.messagesOff")}
          href={`${SETTINGS}#messages`}
          testId="kpi-messages"
        />
      </div>

      {/* the root layout sends only a few namespaces to the client; these parts need their own */}
      <NextIntlClientProvider locale={locale} messages={{ checkInDesk: messages.checkInDesk }}>
        <Suggestion board={b} />
        {b.noCountry.length > 0 ? (
          <Alert tone="warning" live={false} title={t("noCountry.title")}>
            <p>
              {t("noCountry.text")}{" "}
              {b.noCountry.map((l, i) => (
                <span key={l.id}>
                  {i > 0 ? t("comma") : null}
                  <Link href={`/properties/${l.id}#settings`} className="font-semibold underline">
                    <bdi>{l.title}</bdi>
                  </Link>
                </span>
              ))}
            </p>
          </Alert>
        ) : null}
        {b.units.length > 0 ? <ToReport units={b.units} now={b.now} /> : null}
        <Card
          title={t("arrivals.title")}
          description={t("arrivals.sub", { days: DESK_DAYS })}
          actions={
            <div className="flex flex-wrap items-start justify-end gap-2">
              {toAsk.length > 1 ? (
                <AskCheckIn
                  guests={toAsk.map((r) => ({
                    bookingId: r.bookingId,
                    guestName: r.guestName,
                    ask: r.ask!,
                    first: r.linkSentAt === null,
                  }))}
                  variant="primary"
                  testId="send-reminders"
                />
              ) : null}
            </div>
          }
        >
          <Arrivals desk={b} />
          <WhenOpen href="/api/v1/reservations/registrations">
            <p className="border-t border-border pt-4 text-xs text-muted">
              {t("table.text")}{" "}
              <a
                href="/api/v1/reservations/registrations"
                download
                className="font-semibold text-accent hover:underline"
              >
                {t("table.download")}
              </a>
            </p>
          </WhenOpen>
        </Card>
      </NextIntlClientProvider>
    </div>
  );
}

/** What waits for the host right now, and the next time it does. */
function filings(b: CheckInBoard): {
  now: number;
  late: number;
  next: { due: string; timezone: string } | null;
} {
  const stays = b.units.flatMap((u) => u.stays);
  const waiting = stays.filter(
    (s) =>
      ["late", "changed", "open"].includes(s.state) ||
      (s.state === "answers" && s.from !== null && s.from <= b.now),
  );
  const [next] = waiting
    .flatMap((s) => (s.due && s.state !== "late" ? [{ due: s.due, timezone: s.timezone }] : []))
    .sort((a, z) => a.due.localeCompare(z.due));
  return {
    now: waiting.length,
    late: waiting.filter((s) => s.state === "late").length,
    next: next ?? null,
  };
}

/** The one thing worth switching on that this portfolio does not use yet. */
async function Suggestion({ board: b }: { board: CheckInBoard }) {
  const say = await getTranslations("checkInDesk.suggest");
  const [most] = [...b.couldRegister].sort((a, z) => z.listings - a.listings);
  if (!most) return null;
  return (
    <Card
      variant="secondary"
      title={say("title", { n: most.listings, authority: AUTHORITY_NAMES[most.authority] })}
      description={say(`text.${most.authority}`)}
      actions={
        <LinkButton
          href={`${SETTINGS}#register`}
          variant="primary"
          size="sm"
          data-testid="suggest-register"
        >
          {say("go")}
        </LinkButton>
      }
      data-testid="check-in-suggestion"
    />
  );
}
