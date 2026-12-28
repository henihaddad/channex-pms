import { Dots } from "@/components/dots";
import Link from "@/components/link";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { dayIn, DEFAULT_SLA, LocalDate, type GuideSectionKind, type InboxView } from "@pms/core";
import { periodName } from "@pms/jobs";
import { reasonTexts, sourcesText, writeHref, type Sourced } from "@/components/autopilot-text";
import type { Say } from "@/components/smart-pricing-text";
import {
  Alert,
  Button,
  Card,
  Chip,
  EmptyState,
  Input,
  LinkButton,
  PageHeader,
  Select,
  SubmitButton,
  cn,
} from "@/components/ui";
import {
  channelLabel,
  clock,
  dayMonth,
  elapsed,
  instant,
  nightsBetween,
  stay as stayDates,
} from "@/lib/format";
import { InboxKeys } from "./inbox-keys";
import { OpenAtNewest } from "./open-at-newest";
import { presetDate, SNOOZE_TIME } from "./snooze";
import { CheckInCard } from "@/components/check-in-panel";
import { StayExtrasCard } from "@/components/stay-extras-card";
import { Requests } from "@/components/stay-extras-requests";
import { guard, partOf } from "@/server/guard";
import { providerLabel } from "@/server/inbox";
import { loadCheckInPanel } from "../reservations/check-in/check-in.actions";
import { loadRebookingDraft } from "../reservations/double-bookings/double-bookings.actions";
import { loadStayExtras } from "../reservations/extras/extras.actions";
import { RequestCard } from "../reservations/requests/request-card";
import { PauseAutopilot, ResumeAutopilot, SentAnswer, WaitingAnswer } from "./autopilot-answer";
import { Composer, type AutopilotOffer } from "./composer";
import {
  assignThreadAction,
  listInbox,
  loadThread,
  messagingGaps,
  retryMessageAction,
  setThreadStateAction,
  snoozeThreadAction,
  tagThreadAction,
} from "./inbox.actions";

export async function generateMetadata() {
  const t = await getTranslations("inbox");
  return { title: t("title") };
}

const VIEWS: InboxView[] = [
  "needs_reply",
  "breaching_sla",
  "assigned_to_me",
  "unassigned",
  "inquiries",
  "arriving",
  "in_house",
  "snoozed",
  "closed",
  "all",
];
/** The four views the design keeps in front; the rest sit behind "More". */
const FRONT: InboxView[] = ["needs_reply", "breaching_sla", "arriving", "all"];

/**
 * The unified inbox (spec 09 §9.1–9.4, design canvas November 2026): one list of conversations
 * with the four views that matter in front, and the open conversation beside it — the booking in
 * one line, the messages as a chat, how long the guest has waited against the target, and the
 * composer that drafts from the guest guide.
 */
export default async function InboxPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const sp = await searchParams;
  const t = await getTranslations("inbox");
  const tg = await getTranslations("guides");
  const ta = await getTranslations("autopilot");
  const te = await getTranslations("stayExtras");
  const tc = await getTranslations("checkInDesk");
  const tdb = await getTranslations("doubleBookings");
  const locale = await getLocale();
  const messages = await getMessages();
  // three independent reads, three transactions: run them together, not one after the other
  const [listing, picked, gaps] = await Promise.all([
    guard(() =>
      listInbox({
        view: sp.view,
        propertyId: sp.property ?? null,
        provider: sp.provider ?? null,
        q: sp.q ?? null,
      }),
    ),
    sp.thread ? guard(() => loadThread({ threadId: sp.thread! })) : Promise.resolve(null),
    // CXMSG-1: a property whose channel manager has no Messages app is named here, never a silent empty inbox
    guard(() => messagingGaps()),
  ]);
  // beside the list there is room for a conversation: the first one stands there, still unread
  const first = sp.thread ? undefined : listing.rows[0];
  const open = first ? await guard(() => loadThread({ threadId: first.id, peek: true })) : picked;
  const keep = `${sp.property ? `&property=${sp.property}` : ""}${sp.q ? `&q=${encodeURIComponent(sp.q)}` : ""}`;
  const qs = (view: string) =>
    `/inbox?view=${view}${keep}${sp.thread ? `&thread=${sp.thread}` : ""}`;
  const hidden = (threadId: string, propertyId: string) => (
    <>
      <input type="hidden" name="threadId" value={threadId} />
      <input type="hidden" name="propertyId" value={propertyId} />
    </>
  );
  const nowIso = new Date().toISOString();
  const weekday = (iso: string) =>
    new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, {
      weekday: "short",
      timeZone: "UTC",
    }).format(new Date(`${iso}T12:00:00Z`));
  // every line goes by the clock of the home that it is about
  const stayWord = (arrival: string | null, departure: string | null, zone: string): string => {
    if (!arrival || !departure) return t("inquiry");
    const today = dayIn(nowIso, zone);
    if (arrival === today) return t("row.arrivesToday");
    if (arrival > today) return t("row.arrives", { day: weekday(arrival) });
    if (departure > today) return t("row.inHouse");
    return t("row.leftOn", { day: dayMonth(departure, locale) });
  };
  const when = (iso: string | null, zone: string) => {
    if (!iso) return "";
    const today = dayIn(nowIso, zone);
    const on = dayIn(instant(iso), zone);
    if (on === today) return elapsed(iso, new Date(), locale);
    return on === LocalDate.parse(today).minusDays(1).toString()
      ? t("row.yesterday")
      : dayMonth(on, locale);
  };
  const pill = (active: boolean, tone: "dark" | "amber" | "plain") =>
    cn(
      "inline-flex h-8 shrink-0 items-center rounded-full px-3 text-[13px] font-semibold whitespace-nowrap transition-colors",
      active
        ? "bg-foreground text-background"
        : tone === "amber"
          ? "bg-warning-soft text-warning-soft-foreground"
          : "border border-border-control text-muted hover:text-foreground",
    );
  const say = ta as unknown as Say;
  const sectionName = (kind: GuideSectionKind): string => tg(`sections.${kind}`);
  const sourcesOf = (parts: readonly Sourced[]): string =>
    sourcesText(parts, say, sectionName, locale);
  /** Where to put an answer right, or to write the one that was missing. */
  const guideOf = (propertyId: string, parts: readonly Sourced[]): string | null => {
    const quoted = parts.find((p) => p.source === "guide" && p.section);
    return quoted
      ? `/properties/${propertyId}/guide?locale=${locale}&section=${quoted.section ?? ""}`
      : null;
  };
  const pending = open?.autopilot.open ?? null;
  const waiting = pending?.state === "waiting" && pending.draft && pending.sendAfter;
  /** What the composer says about it: the draft that is in the box, or why there is none. */
  const offer: AutopilotOffer | null = (() => {
    if (!open || !pending || waiting) return null;
    const missing = pending.reasons.find((r) => r.kind === "not_written");
    const why = reasonTexts(
      // "for now it only writes drafts" is known; what is particular to this message is not
      pending.reasons.filter((r) => pending.state !== "ready" || r.kind !== "drafts_only"),
      say,
      locale,
    ).slice(0, 2);
    const ready = pending.state === "ready" && pending.draft !== null;
    return {
      decisionId: pending.id,
      title: ready ? ta("thread.ready") : ta("thread.held"),
      lines: ready
        ? [...why, ta("thread.readyWhy", { sources: sourcesOf(pending.parts) })]
        : pending.draft
          ? [...why, `${ta("thread.partial")}.`]
          : why,
      body: pending.draft,
      useLabel: ready ? null : ta("thread.usePart"),
      link: missing
        ? {
            href: writeHref(open.detail.propertyId, missing.topic, locale),
            label: ta("thread.writeGuide"),
          }
        : null,
    };
  })();
  const openRow = open ? listing.rows.find((r) => r.id === open.detail.id) : undefined;
  const booking = open?.detail.booking ?? null;
  // what this guest asked to add and how far their check-in is, without leaving the conversation
  const stay = open && booking && { propertyId: open.detail.propertyId, bookingId: booking.id };
  const [extras, checkIn] = stay
    ? await Promise.all([partOf(() => loadStayExtras(stay)), partOf(() => loadCheckInPanel(stay))])
    : [null, null];
  const asked = checkIn && checkIn.steps.length > 0 && !checkIn.forgotten ? checkIn : null;
  // "Write to Rafael" on the page about a double booking: the letter waits in the box
  const letter =
    picked && booking && /^(none|[0-9a-f-]{36})$/.test(sp.offer ?? "")
      ? await partOf(() =>
          loadRebookingDraft({
            threadId: picked.detail.id,
            propertyId: picked.detail.propertyId,
            offer: sp.offer === "none" ? null : sp.offer!,
          }),
        )
      : null;
  const lastInbound = open
    ? [...open.detail.messages]
        .reverse()
        .find((m) => m.kind === "guest_message" && m.direction === "inbound")
    : undefined;
  /** "Tue 24 Nov, 09:00" in the property's time zone. */
  const zoned = (iso: string, timeZone: string) =>
    `${new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, {
      weekday: "short",
      day: "numeric",
      month: "short",
      timeZone,
    }).format(new Date(iso))}, ${clock(iso, timeZone, locale)}`;
  const slaText = (sla: { breached: boolean; remainingMinutes: number | null }) => {
    if (sla.breached) return t("slaBreached");
    const m = sla.remainingMinutes ?? 0;
    return m >= 60
      ? t("slaLeftHours", { hours: Math.floor(m / 60) })
      : t("slaLeft", { minutes: m });
  };
  /** The channel a conversation came through; one about a statement comes from an owner. */
  const fromWhere = (provider: string) =>
    provider === "owner" ? t("fromOwner") : channelLabel(providerLabel(provider));
  const via = (provider: string) => (provider === "owner" ? t("viaMail") : providerLabel(provider));
  const searching = Boolean(sp.q || sp.property);
  const weekdayOf = (iso: string) =>
    new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, {
      weekday: "long",
      timeZone: "UTC",
    }).format(new Date(`${iso}T12:00:00Z`));

  if (listing.counts.open === 0 && listing.rows.length === 0 && !sp.q && !sp.property)
    return (
      <div className="flex flex-col gap-5">
        <PageHeader title={t("title")} description={t("lead")} titleOnPhone={false} />
        {gaps.length > 0 ? (
          <Alert tone="warning" data-testid="messages-app-missing">
            {t("messagesAppMissing", { properties: gaps.map((g) => g.title).join(", ") })}
          </Alert>
        ) : null}
        <Card className="items-center px-8 py-12 text-center">
          <div
            className="mx-auto flex w-[420px] max-w-full flex-col gap-2 rounded-[14px] border border-border bg-surface-secondary p-3 text-start text-xs"
            aria-hidden="true"
          >
            <span className="self-start rounded-xl rounded-bl-sm border border-border bg-surface px-2.5 py-1.5">
              {t("emptyPreview.question")}
            </span>
            <span className="self-end rounded-xl rounded-br-sm bg-accent px-2.5 py-1.5 text-white">
              {t("emptyPreview.answer")}
            </span>
          </div>
          <h2 className="mt-4 font-display text-xl font-bold">{t("emptyTitle")}</h2>
          <p className="mx-auto mt-2 max-w-[460px] text-sm leading-relaxed text-muted">
            {t("empty")}
          </p>
          <div className="mt-4">
            <LinkButton href="/channels" variant="primary" size="lg">
              {t("connectChannel")}
            </LinkButton>
          </div>
        </Card>
      </div>
    );

  return (
    // the root layout sends only a few namespaces to the client; the autopilot's buttons need theirs
    <NextIntlClientProvider
      locale={locale}
      messages={{
        autopilot: {
          thread: messages.autopilot.thread,
          gone: messages.autopilot.gone,
          failed: messages.autopilot.failed,
        },
        stayExtras: messages.stayExtras,
        checkInDesk: messages.checkInDesk,
        checkIn: messages.checkIn,
      }}
    >
      <div
        className={cn("flex flex-col gap-5", sp.thread && open && "max-lg:gap-0")}
        data-own-keys="inbox"
      >
        <InboxKeys />
        <PageHeader title={t("title")} description={t("lead")} titleOnPhone={false} />
        {gaps.length > 0 ? (
          <Alert
            tone="warning"
            className={sp.thread && open ? "max-lg:hidden" : undefined}
            data-testid="messages-app-missing"
          >
            {t("messagesAppMissing", { properties: gaps.map((g) => g.title).join(", ") })}
          </Alert>
        ) : null}
        <div className="grid gap-5 lg:min-h-[720px] lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <section
            className={cn(
              "flex min-w-0 flex-col overflow-hidden rounded-card border border-border bg-surface outline-none",
              sp.thread && open ? "hidden lg:flex" : "",
            )}
            aria-label={t("listRegion")}
            // clicking anywhere in the list focuses it, so the single-letter keys apply here only
            tabIndex={-1}
            data-inbox-region
          >
            <nav
              className="flex items-center gap-1.5 border-b border-default px-3.5 py-3"
              aria-label={t("filters")}
              data-testid="inbox-filters"
            >
              <div className="scrollbar-none flex min-w-0 flex-1 gap-1.5 overflow-x-auto">
                {FRONT.map((v) => (
                  <Link
                    key={v}
                    href={qs(v)}
                    className={pill(listing.view === v, v === "breaching_sla" ? "amber" : "plain")}
                  >
                    {t(`views.${v}`)}
                    {v === "needs_reply" && listing.counts.needsReply
                      ? ` · ${listing.counts.needsReply}`
                      : ""}
                    {v === "breaching_sla" && listing.counts.breaching
                      ? ` · ${listing.counts.breaching}`
                      : ""}
                  </Link>
                ))}
              </div>
              <details className="relative shrink-0">
                <summary
                  className={cn(
                    "grid h-8 w-8 cursor-pointer list-none place-items-center rounded-full text-sm [&::-webkit-details-marker]:hidden",
                    !FRONT.includes(listing.view)
                      ? "bg-foreground text-background"
                      : "border border-border-control text-muted hover:text-foreground",
                  )}
                  aria-label={t("moreViews")}
                  title={t("moreViews")}
                >
                  <span aria-hidden="true">⋯</span>
                </summary>
                <div className="absolute end-0 top-full z-20 mt-1 flex w-64 flex-col gap-1 rounded-xl border border-border bg-surface p-2 shadow-float">
                  {VIEWS.filter((v) => !FRONT.includes(v)).map((v) => (
                    <Link
                      key={v}
                      href={qs(v)}
                      aria-current={listing.view === v ? "true" : undefined}
                      className={cn(
                        "rounded-lg px-2.5 py-1.5 text-sm hover:bg-default",
                        listing.view === v ? "font-semibold text-foreground" : "text-muted",
                      )}
                    >
                      {t(`views.${v}`)}
                    </Link>
                  ))}
                </div>
              </details>
            </nav>
            <form
              role="search"
              className="flex flex-wrap items-center gap-2 border-b border-default px-3.5 py-2.5"
              data-testid="inbox-search"
            >
              <input type="hidden" name="view" value={listing.view} />
              <Input
                type="search"
                name="q"
                defaultValue={sp.q ?? ""}
                placeholder={t("search")}
                aria-label={t("searchLabel")}
                variant="secondary"
                className="h-8 min-w-0 flex-1 text-[13px]"
              />
              {listing.properties.length > 1 ? (
                <Select
                  name="property"
                  defaultValue={sp.property ?? ""}
                  aria-label={t("propertyFilter")}
                  size="sm"
                  className="w-40"
                >
                  <option value="">{t("allProperties")}</option>
                  {listing.properties.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title}
                    </option>
                  ))}
                </Select>
              ) : null}
              <Button type="submit" variant="secondary" size="sm">
                {t("filter")}
              </Button>
              {searching ? (
                <Link
                  href={`/inbox?view=${listing.view}`}
                  className="text-xs font-semibold text-muted hover:text-foreground"
                >
                  {t("clearSearch")}
                </Link>
              ) : null}
            </form>
            {listing.rows.length === 0 ? (
              <EmptyState
                title={t("viewEmptyTitle")}
                description={t("viewEmpty", { view: t(`views.${listing.view}`) })}
                className="px-4"
                action={
                  <LinkButton
                    href={searching ? `/inbox?view=${listing.view}` : "/inbox?view=all"}
                    variant="secondary"
                    size="sm"
                  >
                    {searching ? t("clearSearch") : t("showAll")}
                  </LinkButton>
                }
              />
            ) : null}
            <ul className="flex flex-col overflow-y-auto">
              {listing.rows.map((r) => {
                const ours = r.previewFrom !== "guest";
                const selected = open?.detail.id === r.id;
                const auto = listing.autopilot[r.id];
                return (
                  <li key={r.id}>
                    <Link
                      href={`/inbox?view=${listing.view}&thread=${r.id}${keep}`}
                      className={cn(
                        "block border-b border-default border-s-[3px] px-4 py-3.5 transition-colors hover:bg-surface-secondary",
                        !selected
                          ? "border-s-transparent"
                          : sp.thread
                            ? "border-s-accent bg-selected"
                            : // opened by itself, beside the list: nothing is selected on a phone
                              "border-s-transparent lg:border-s-accent lg:bg-selected",
                      )}
                      aria-current={selected ? "true" : undefined}
                      data-testid="thread-row"
                      data-unread={r.unreadCount}
                    >
                      <div className="flex items-baseline justify-between gap-2.5">
                        <span className="inline-flex min-w-0 items-center gap-1.5">
                          <strong
                            className={cn(
                              "truncate text-sm",
                              r.unreadCount > 0 ? "font-bold" : "font-medium",
                            )}
                          >
                            {r.guestName}
                          </strong>
                          {r.unreadCount > 0 ? (
                            <>
                              <span
                                className="inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-bold text-accent-foreground"
                                data-testid="unread"
                                aria-hidden="true"
                              >
                                {r.unreadCount}
                              </span>
                              <span className="sr-only">
                                {t("unreadCount", { n: r.unreadCount })}
                              </span>
                            </>
                          ) : null}
                        </span>
                        {r.sla.needsReply ? (
                          <span
                            className="inline-flex shrink-0 items-center gap-1.5 text-xs text-muted"
                            data-testid="sla-chip"
                            data-breached={r.sla.breached ? "1" : "0"}
                          >
                            {/* the target in words, not only in amber (WCAG 1.4.1) */}
                            <Chip size="sm" color={r.sla.breached ? "warning" : "default"}>
                              {slaText(r.sla)}
                            </Chip>
                            {when(r.lastInboundAt, r.timezone)}
                          </span>
                        ) : (
                          <span className="shrink-0 text-xs text-muted">
                            {when(r.lastMessageAt, r.timezone)}
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 truncate text-[13px] text-muted">
                        <Dots
                          parts={[
                            r.propertyTitle,
                            fromWhere(r.provider),
                            stayWord(r.arrivalDate, r.departureDate, r.timezone),
                            r.assigneeName,
                            r.state !== "open" && t(`states.${r.state}`),
                          ]}
                        />
                      </p>
                      {/* cut at the end of the guest's own language, not of the console's */}
                      <p
                        dir={ours ? undefined : "auto"}
                        className={cn(
                          "mt-1.5 truncate text-[13px] ltr:text-left rtl:text-right",
                          ours ? "text-muted" : "text-foreground",
                        )}
                      >
                        {ours
                          ? `${t(r.previewFrom === "automation" ? "row.auto" : "row.you")}: `
                          : ""}
                        {r.preview}
                      </p>
                      {auto || r.tags.length > 0 ? (
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {auto ? (
                            <Chip size="sm" color="accent" data-testid="autopilot-chip">
                              {auto === "waiting"
                                ? ta("thread.chipWaiting")
                                : ta("thread.chipReady")}
                            </Chip>
                          ) : null}
                          {r.tags.map((tag) => (
                            <Chip key={tag} size="sm">
                              {tag}
                            </Chip>
                          ))}
                        </div>
                      ) : null}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </section>

          {open ? (
            <section
              className={cn(
                "min-w-0 flex-col overflow-clip bg-surface outline-none max-lg:min-h-dvh lg:rounded-card lg:border lg:border-border",
                sp.thread ? "flex" : "hidden lg:flex",
              )}
              data-testid="conversation"
              // on a phone it takes the screen, as in a messenger (globals.css)
              data-phone-screen={sp.thread ? "" : undefined}
              aria-label={t("threadRegion", { name: open.detail.guestName })}
              tabIndex={-1}
              data-inbox-region
            >
              <header className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-x-3 gap-y-2.5 border-b border-default bg-surface px-4 py-3 lg:relative lg:px-5 lg:py-4">
                <div className="relative min-w-0 max-lg:basis-full max-lg:ps-9">
                  <Link
                    href={`/inbox?view=${listing.view}${keep}`}
                    aria-label={t("title")}
                    className="absolute inset-y-0 -start-2.5 grid w-11 place-items-center text-xl lg:hidden"
                  >
                    <span aria-hidden="true" className="rtl:-scale-x-100">
                      ‹
                    </span>
                  </Link>
                  <h2 className="text-base font-bold">
                    {booking ? (
                      <Link href={`/reservations/${booking.id}`} className="hover:underline">
                        <bdi>{open.detail.guestName}</bdi>
                      </Link>
                    ) : (
                      <bdi>{open.detail.guestName}</bdi>
                    )}
                  </h2>
                  <p
                    className="mt-0.5 text-[13px] text-muted"
                    data-testid="booking-sidebar"
                    data-arrival={booking?.arrivalDate ?? ""}
                    data-departure={booking?.departureDate ?? ""}
                  >
                    <Dots
                      parts={[
                        open.detail.propertyTitle,
                        booking
                          ? `${dayMonth(booking.arrivalDate, locale)}–${dayMonth(booking.departureDate, locale)}`
                          : t("inquiry"),
                        booking &&
                          t("nightsCount", {
                            n: nightsBetween(booking.arrivalDate, booking.departureDate),
                          }),
                        t("viaChannel", {
                          channel: fromWhere(open.detail.provider),
                        }),
                      ]}
                    />
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {booking ? (
                    // on a phone the guest's name leads there
                    <LinkButton
                      href={`/reservations/${booking.id}`}
                      size="sm"
                      className="max-lg:hidden"
                    >
                      {t("reservation")}
                    </LinkButton>
                  ) : null}
                  {asked ? (
                    <details data-testid="conversation-check-in" data-done={asked.done}>
                      <summary className="inline-flex h-8 cursor-pointer list-none items-center gap-1.5 rounded-full border border-border-control px-3 text-[13px] font-semibold pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
                        {tc("card.pill")}
                        {asked.done ? (
                          <>
                            <span aria-hidden="true" className="text-success">
                              ✓
                            </span>
                            <span className="sr-only">({tc("arrivals.done")})</span>
                          </>
                        ) : (
                          <span className="font-normal text-muted">
                            {tc("kpi.toDo", { n: asked.steps.filter((s) => !s.done).length })}
                          </span>
                        )}
                      </summary>
                      <div className="absolute end-3 top-full z-20 mt-1 max-h-[60vh] w-96 max-w-[calc(100%-1.5rem)] overflow-y-auto rounded-xl border border-border bg-surface p-4 shadow-float">
                        <CheckInCard panel={asked} bare />
                      </div>
                    </details>
                  ) : null}
                  {extras && (extras.open || extras.orders.some((o) => o.state === "confirmed")) ? (
                    <details data-testid="conversation-extras">
                      <summary className="inline-flex h-8 cursor-pointer list-none items-center rounded-full border border-border-control px-3 text-[13px] font-semibold pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
                        {te("card.title")}
                      </summary>
                      <div className="absolute end-3 top-full z-20 mt-1 max-h-[60vh] w-96 max-w-[calc(100%-1.5rem)] overflow-y-auto rounded-xl border border-border bg-surface p-4 shadow-float">
                        <StayExtrasCard panel={{ ...extras, requests: [] }} bare />
                      </div>
                    </details>
                  ) : null}
                  <details className="relative" data-assign>
                    <summary className="inline-flex h-8 cursor-pointer list-none items-center rounded-full border border-border-control px-3 text-[13px] font-semibold pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
                      {open.detail.assigneeId
                        ? (open.users.find((u) => u.id === open.detail.assigneeId)?.name ??
                          t("assign"))
                        : t("assign")}
                    </summary>
                    <form
                      action={assignThreadAction}
                      className="absolute end-0 top-full z-20 mt-1 flex w-64 flex-col gap-2 rounded-xl border border-border bg-surface p-3 shadow-float"
                    >
                      {hidden(open.detail.id, open.detail.propertyId)}
                      <Select
                        name="assigneeId"
                        label={t("assignee")}
                        defaultValue={open.detail.assigneeId ?? ""}
                        testId="assignee"
                        size="sm"
                      >
                        <option value="">{t("unassigned")}</option>
                        <option value="me">{t("me")}</option>
                        {open.users.map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.name}
                          </option>
                        ))}
                      </Select>
                      <SubmitButton size="sm" variant="primary">
                        {t("assign")}
                      </SubmitButton>
                    </form>
                  </details>
                  <details className="relative">
                    <summary
                      className="inline-flex h-8 w-8 cursor-pointer list-none items-center justify-center rounded-full border border-border-control text-sm pointer-coarse:size-11 [&::-webkit-details-marker]:hidden"
                      aria-label={t("threadTools")}
                      title={t("threadTools")}
                    >
                      <span aria-hidden="true">⋯</span>
                    </summary>
                    <div className="absolute end-0 top-full z-20 mt-1 flex w-72 flex-col gap-2 rounded-xl border border-border bg-surface p-3 shadow-float">
                      {open.detail.state === "open" ? (
                        <div className="flex flex-wrap gap-2">
                          <form action={setThreadStateAction} data-close-thread>
                            {hidden(open.detail.id, open.detail.propertyId)}
                            <input type="hidden" name="state" value="closed" />
                            <input type="hidden" name="reason" value="resolved" />
                            <SubmitButton variant="secondary" size="sm" testId="close-thread">
                              {t("close")}
                            </SubmitButton>
                          </form>
                          {open.capabilities.noReplyNeeded ? (
                            <form action={setThreadStateAction}>
                              {hidden(open.detail.id, open.detail.propertyId)}
                              <input type="hidden" name="state" value="no_reply_needed" />
                              <SubmitButton variant="secondary" size="sm" testId="no-reply-needed">
                                {t("noReplyNeeded")}
                              </SubmitButton>
                            </form>
                          ) : null}
                        </div>
                      ) : (
                        <form action={setThreadStateAction}>
                          {hidden(open.detail.id, open.detail.propertyId)}
                          <input type="hidden" name="state" value="open" />
                          <SubmitButton variant="secondary" size="sm" testId="reopen-thread">
                            {t("reopen")}
                          </SubmitButton>
                        </form>
                      )}
                      <form action={snoozeThreadAction} className="flex flex-col gap-2">
                        {hidden(open.detail.id, open.detail.propertyId)}
                        <p className="text-xs font-semibold">
                          {t("snooze")}{" "}
                          <span className="font-normal text-muted">
                            · {t("snoozeZone", { zone: open.timeZone })}
                          </span>
                        </p>
                        <div className="flex flex-wrap gap-2">
                          {(["tomorrow", "next_week"] as const).map((preset) => {
                            const date = presetDate(preset, new Date(), open.timeZone);
                            return (
                              <SubmitButton
                                key={preset}
                                name="preset"
                                value={preset}
                                variant="secondary"
                                size="sm"
                                testId={`snooze-${preset}`}
                              >
                                {t(`snoozePresets.${preset}`, {
                                  day: weekdayOf(date),
                                  time: SNOOZE_TIME,
                                })}
                              </SubmitButton>
                            );
                          })}
                        </div>
                        <div className="flex items-end gap-2">
                          <Input
                            type="datetime-local"
                            name="until"
                            aria-label={t("snoozeCustom", { zone: open.timeZone })}
                            className="h-8 min-w-0 flex-1 text-xs"
                            variant="secondary"
                          />
                          <SubmitButton variant="secondary" size="sm">
                            {t("snooze")}
                          </SubmitButton>
                        </div>
                      </form>
                      <form action={tagThreadAction} className="flex items-end gap-2">
                        {hidden(open.detail.id, open.detail.propertyId)}
                        <Input
                          name="tags"
                          defaultValue={open.detail.tags.join(", ")}
                          placeholder={t("tags")}
                          aria-label={t("tag")}
                          className="min-w-0 flex-1"
                          variant="secondary"
                        />
                        <SubmitButton variant="secondary" size="sm">
                          {t("tag")}
                        </SubmitButton>
                      </form>
                      {open.autopilot.mode !== "off" && !open.autopilot.pausedUntil ? (
                        <PauseAutopilot
                          propertyId={open.detail.propertyId}
                          threadId={open.detail.id}
                        />
                      ) : null}
                    </div>
                  </details>
                </div>
              </header>
              {extras && extras.requests.length > 0 ? (
                <div
                  className="border-b border-default bg-accent-soft/40 px-5 py-3.5"
                  data-testid="conversation-requests"
                >
                  <Requests requests={extras.requests} compact />
                </div>
              ) : null}
              {open.detail.state !== "open" ? (
                // closing (E) is one click to undo, right where it happened
                <div
                  className="flex flex-wrap items-center justify-between gap-2 border-b border-default bg-surface-secondary px-5 py-2.5 text-[13px]"
                  data-testid="thread-closed"
                >
                  <span>{t("closedBanner", { state: t(`states.${open.detail.state}`) })}</span>
                  <form action={setThreadStateAction}>
                    {hidden(open.detail.id, open.detail.propertyId)}
                    <input type="hidden" name="state" value="open" />
                    <SubmitButton variant="secondary" size="sm" testId="undo-close">
                      {t("reopen")}
                    </SubmitButton>
                  </form>
                </div>
              ) : null}
              {open.autopilot.mode !== "off" && open.autopilot.pausedUntil ? (
                <div
                  className="flex flex-wrap items-center justify-between gap-2 border-b border-default bg-surface-secondary px-5 py-2.5 text-[13px]"
                  data-testid="autopilot-paused"
                >
                  <span>
                    {ta("thread.pausedHere", {
                      when: zoned(open.autopilot.pausedUntil, open.timeZone),
                    })}
                  </span>
                  <ResumeAutopilot propertyId={open.detail.propertyId} threadId={open.detail.id} />
                </div>
              ) : null}
              {open.request ? (
                <div className="px-4 pt-4 lg:px-5">
                  <RequestCard r={open.request} compact />
                </div>
              ) : open.statement ? (
                <Link
                  href={`/owners/statements/${open.statement.statementId}`}
                  className="mx-4 mt-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-2xl bg-accent-soft px-3.5 py-2.5 text-sm text-accent-soft-foreground hover:underline lg:mx-5"
                  data-testid="about-statement"
                >
                  <span>
                    {t("aboutStatement", {
                      period: periodName(
                        open.statement.periodFrom,
                        open.statement.periodTo,
                        locale,
                      ),
                      property: open.statement.propertyTitle,
                    })}
                  </span>
                  <span className="font-semibold">{t("openStatement")}</span>
                </Link>
              ) : open.inquiry ? (
                <div
                  className="mx-4 mt-4 rounded-2xl bg-accent-soft px-3 py-2 text-xs text-accent-soft-foreground lg:mx-5"
                  data-testid="inquiry-card"
                >
                  <p className="font-semibold">{t(`inquiryKinds.${open.inquiry.kind}`)}</p>
                  <p>
                    {open.inquiry.checkIn && open.inquiry.checkOut
                      ? stayDates(open.inquiry.checkIn, open.inquiry.checkOut, locale)
                      : "?"}{" "}
                    · {t("guestsCount", { n: open.inquiry.guests ?? 0 })}
                    {open.inquiry.priceText ? ` · ${open.inquiry.priceText}` : ""}
                  </p>
                  {open.inquiry.deadline ? (
                    <p className="text-danger">
                      {t("respondByAt", { when: zoned(open.inquiry.deadline, open.timeZone) })}
                    </p>
                  ) : null}
                </div>
              ) : null}
              {/* reversed, so that the pane starts at its end: people come for the newest message */}
              <div
                className="scrollbar flex flex-1 flex-col-reverse lg:max-h-[52vh] lg:overflow-y-auto"
                data-testid="messages"
                role="log"
                aria-label={t("thread")}
                tabIndex={0}
              >
                <div className="flex shrink-0 grow flex-col gap-3.5 p-4 lg:p-5">
                  {open.detail.messages.map((m) => {
                    const out = m.direction === "outbound";
                    const note = m.kind === "note";
                    const answer = open.autopilot.sent[m.id];
                    const author = note
                      ? [t("note"), m.authorName]
                      : m.authorType === "automation"
                        ? m.automationRuleName
                          ? [
                              t("automation"),
                              `${m.automationRuleName}${m.automationRuleVersion ? ` v${m.automationRuleVersion}` : ""}`,
                            ]
                          : answer
                            ? [ta("title"), ta("thread.from", { sources: sourcesOf(answer.parts) })]
                            : [t("automation")]
                        : m.authorType === "system"
                          ? [t("system")]
                          : m.authorType === "guest"
                            ? [open.detail.guestName.split(" ")[0] ?? open.detail.guestName]
                            : [m.authorName ?? t("row.you")];
                    const bubble = (
                      <div
                        key={m.id}
                        className={cn(
                          "px-3.5 py-2.5 text-sm leading-normal",
                          answer ? "" : "max-w-[78%]",
                          note
                            ? "max-w-full self-stretch rounded-xl bg-warning-soft"
                            : out
                              ? "self-end rounded-2xl rounded-br-sm bg-accent text-white"
                              : "self-start rounded-2xl rounded-bl-sm bg-background",
                        )}
                        data-testid="message"
                        data-kind={m.kind}
                        data-delivery={m.deliveryState ?? ""}
                        data-guest-waits={
                          openRow?.sla.needsReply && m.id === lastInbound?.id ? "" : undefined
                        }
                      >
                        <p dir="auto" className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                          {m.body}
                        </p>
                        {m.attachments.map((a) => (
                          <p key={a.id} className="text-xs underline">
                            📎 {a.filename}
                          </p>
                        ))}
                        <span
                          className={cn(
                            "mt-1 block text-[11px]",
                            out && !note ? "text-white/80" : "text-muted",
                          )}
                        >
                          <Dots
                            parts={[
                              ...author,
                              when(m.sentAt, open.detail.timezone),
                              m.kind === "guest_message" &&
                                out &&
                                m.deliveryState !== "sent" &&
                                t(`delivery.${m.deliveryState ?? "queued"}`),
                            ]}
                          />
                        </span>
                        {m.deliveryState === "failed" ? (
                          <form
                            action={retryMessageAction}
                            className="mt-1.5 flex items-center gap-2"
                          >
                            {hidden(open.detail.id, open.detail.propertyId)}
                            <input type="hidden" name="messageId" value={m.id} />
                            <SubmitButton variant="secondary" size="sm">
                              {t("retry")}
                            </SubmitButton>
                            {m.deliveryError ? (
                              <span className="text-xs">{m.deliveryError}</span>
                            ) : null}
                          </form>
                        ) : null}
                      </div>
                    );
                    return answer ? (
                      <div key={m.id} className="flex max-w-[78%] flex-col self-end">
                        {bubble}
                        <SentAnswer
                          decisionId={answer.id}
                          propertyId={open.detail.propertyId}
                          wrong={answer.verdict === "wrong"}
                          guideHref={guideOf(open.detail.propertyId, answer.parts)}
                        />
                      </div>
                    ) : (
                      bubble
                    );
                  })}
                  {openRow?.sla.needsReply && lastInbound ? (
                    <span
                      className={cn(
                        "self-center rounded-full px-2.5 py-1 text-xs",
                        openRow.sla.breached
                          ? "bg-warning-soft text-warning-soft-foreground"
                          : "bg-default text-muted",
                      )}
                    >
                      {t("repliedAgo", {
                        ago: elapsed(lastInbound.sentAt, new Date(), locale),
                        target: DEFAULT_SLA.firstResponseMinutes,
                      })}
                    </span>
                  ) : null}
                  {waiting && pending?.draft && pending.sendAfter ? (
                    <WaitingAnswer
                      key={pending.id}
                      decisionId={pending.id}
                      propertyId={open.detail.propertyId}
                      text={pending.draft}
                      sources={sourcesOf(pending.parts)}
                      sendAfter={pending.sendAfter}
                      nowIso={open.nowIso}
                    />
                  ) : null}
                  {/* only when something automatic wrote before: there was nothing to take over otherwise.
                      An answer with its time running ends the pause itself, so it isn't announced */}
                  {open.detail.automationHandover &&
                  !waiting &&
                  open.detail.messages.some(
                    (m) =>
                      m.authorType === "automation" && lastInbound && m.sentAt < lastInbound.sentAt,
                  ) ? (
                    <span
                      className="self-center rounded-2xl bg-warning-soft px-3 py-1.5 text-center text-xs text-balance text-warning-soft-foreground"
                      data-testid="handover"
                    >
                      {t("handover")}
                    </span>
                  ) : null}
                </div>
              </div>
              {/* a letter brings its own box into view, and a request is answered in its card above */}
              {sp.thread && !letter && open.request?.state !== "open" ? (
                <OpenAtNewest
                  thread={open.detail.id}
                  newest={open.detail.messages.at(-1)?.id ?? null}
                />
              ) : null}
              <div className="border-t border-default px-4 pt-3.5 pb-4.5 lg:px-5">
                <Composer
                  key={open.detail.id}
                  threadId={open.detail.id}
                  propertyId={open.detail.propertyId}
                  bookingId={open.detail.bookingId}
                  guestFirstName={open.detail.guestName.split(" ")[0] ?? "guest"}
                  guestLanguage={open.detail.guestLanguage}
                  providerLabel={via(open.detail.provider)}
                  provider={open.detail.provider}
                  // an owner is no guest: neither the texts for a stay nor the guide is for them
                  templates={open.statement ? [] : open.templates}
                  canSend={open.capabilities.messaging && open.detail.state !== "closed"}
                  autopilot={offer}
                  letter={
                    letter && {
                      text: letter.text,
                      note: letter.offers
                        ? tdb("letterNote", { title: letter.offers })
                        : tdb("letterNoteDates"),
                    }
                  }
                  canSuggest={
                    !open.statement &&
                    open.detail.messages.some(
                      (m) => m.kind === "guest_message" && m.direction === "inbound",
                    )
                  }
                  replyPhrases={{
                    greeting: t("draftGreeting", {
                      name: open.detail.guestName.split(" ")[0] ?? "",
                    }),
                    closing: t("draftClosing"),
                    fieldLabels: {
                      wifi_name: tg("fields.wifi_name"),
                      wifi_password: tg("fields.wifi_password"),
                      emergency_phone: tg("fields.emergency_phone"),
                    },
                  }}
                  labels={{
                    replyMode: t("replyMode"),
                    noteMode: t("noteMode"),
                    sendButton: t("sendToVia", {
                      name: open.detail.guestName.split(" ")[0] ?? "",
                      channel: via(open.detail.provider),
                    }),
                    sending: t("sending"),
                    placeholder: t("writeTo", { name: open.detail.guestName.split(" ")[0] ?? "" }),
                    saveNote: t("saveNote"),
                    savingNote: t("savingNote"),
                    template: t("template"),
                    preview: t("previewing"),
                    noteHint: t("noteHint"),
                    missing: t("missing"),
                    waits: tc("card.textWaits", {
                      guest: open.detail.guestName.split(" ")[0] ?? "",
                    }),
                    switchConfirm: t("switchConfirm"),
                    suggest: t("suggest"),
                    suggesting: t("suggesting"),
                    draftedFromGuide: t("draftedFromGuide"),
                    draftedByModel: t("draftedByModel"),
                    draftReady: t("draftReady"),
                    warnSensitive: t("warnSensitive"),
                    warnUnanswered: t("warnUnanswered"),
                    warnUnrecognised: t("warnUnrecognised"),
                    guideLink: t("draftGuideLink"),
                    draftNote: t("draftNote"),
                  }}
                />
              </div>
            </section>
          ) : (
            <section className="hidden rounded-card border border-border bg-surface lg:block">
              <EmptyState title={t("pickThread")} className="p-6" />
            </section>
          )}
        </div>
      </div>
    </NextIntlClientProvider>
  );
}
