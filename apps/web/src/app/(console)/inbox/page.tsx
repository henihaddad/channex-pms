import { writtenByMail } from "@pms/core";
import { Fragment } from "react";
import { getLocale, getTranslations } from "next-intl/server";
import { ClientMessages } from "@/components/client-messages";
import { Dotted } from "@/components/dotted";
import Link from "@/components/link";
import {
  Alert,
  Card,
  Chip,
  Input,
  LinkButton,
  PageHeader,
  Select,
  SubmitButton,
  cn,
} from "@/components/ui";
import {
  asWritten,
  channelLabel,
  dateThere,
  dayMonth,
  dayMonthNear,
  elapsed,
  nightsBetween,
} from "@/lib/format";
import { guard } from "@/server/guard";
import { firstOf, guestNames } from "@/server/guest-name";
import { providerLabel } from "@/server/inbox";
import { AutoHere } from "./auto-here";
import { Conversation } from "./conversation";
import { GuestPanel, GuestPanelButton } from "./guest-panel";
import {
  assignThreadAction,
  listInbox,
  loadThread,
  messagingGaps,
  setThreadStateAction,
  snoozeThreadAction,
  tagThreadAction,
  type InboxListing,
  type ThreadView,
} from "./inbox.actions";
import { AutoRefresh } from "../auto-refresh";
import { RequestCard } from "../reservations/requests/request-card";
import { InboxKeys } from "./inbox-keys";
import { Presence } from "./presence";
import { RequestBar } from "./request-bar";
import { sendPresets } from "./send-time";
import { presetDate, SNOOZE_TIME } from "./snooze";
import { ThreadList } from "./thread-list";
import { ThreadMessages } from "./thread-messages";
import { threadWords } from "./words";

export async function generateMetadata() {
  const t = await getTranslations("inbox");
  return { title: t("title") };
}

const weekdayOf = (iso: string, locale: string) =>
  new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, {
    weekday: "long",
    timeZone: "UTC",
  }).format(new Date(`${iso}T12:00:00Z`));

/**
 * The unified inbox (spec 09 §9.1–9.4): the conversations with the one that cannot wait first, the
 * open conversation with what the guest asks already answered from the calendar and the guide, and
 * the stay beside it, so nobody opens a second tab to reply.
 */
export default async function InboxPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const sp = await searchParams;
  const t = await getTranslations("inbox");
  // three independent reads, three transactions: run them together, not one after the other
  const [listing, open, gaps] = await Promise.all([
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
  const words = await threadWords(new Date());
  const nothingYet =
    listing.counts.open === 0 && listing.rows.length === 0 && !sp.q && !sp.property;
  const head = (
    <>
      {/* the sentence is for a first visit; afterwards the room goes to the conversation */}
      <PageHeader
        title={t("title")}
        {...(nothingYet ? { description: t("lead") } : {})}
        titleOnPhone={false}
      />
      {gaps.length > 0 ? (
        <Alert tone="warning" data-testid="messages-app-missing">
          {t("messagesAppMissing", { properties: gaps.map((g) => g.title).join(", ") })}
        </Alert>
      ) : null}
    </>
  );

  if (nothingYet)
    return (
      <div className="flex flex-col gap-5">
        {head}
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

  const back = `/inbox?view=${listing.view}${sp.property ? `&property=${sp.property}` : ""}${sp.q ? `&q=${encodeURIComponent(sp.q)}` : ""}`;
  return (
    <ClientMessages
      namespaces={["replies", "stays", "guides", "requests", "inbox.file", "perPlace"]}
    >
      <div className="flex flex-col gap-5" data-own-keys="inbox">
        <InboxKeys />
        {head}
        <div
          className={cn(
            "grid gap-4 lg:-mb-4 lg:h-[calc(100dvh-14.625rem)] lg:min-h-[600px] lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]",
            open && "min-[85rem]:grid-cols-[minmax(270px,300px)_minmax(0,1fr)_minmax(240px,262px)]",
          )}
        >
          <ThreadList
            listing={listing}
            selected={open ? open.detail.id : null}
            query={sp.q ?? ""}
            property={sp.property ?? ""}
            words={words}
          />
          {open ? (
            <OpenThread
              open={open}
              back={back}
              words={words}
              stamp={listing.stamp}
              me={listing.me}
            />
          ) : (
            <section className="hidden rounded-card border border-border bg-surface lg:grid lg:place-items-center">
              <NothingOpen listing={listing} />
              <Presence threadId={null} stamp={listing.stamp} others={[]} />
            </section>
          )}
        </div>
      </div>
    </ClientMessages>
  );
}

/** Before a conversation is picked: where to start, and the keys that make it quick. */
async function NothingOpen({ listing }: { listing: InboxListing }) {
  const t = await getTranslations("replies.start");
  const { called } = await guestNames();
  const first = listing.rows[0];
  const keys = [["J", "K"], ["R"], ["S"], ["E"], ["⌘", "↵"]] as const;
  return (
    <div
      className="flex max-w-sm flex-col items-center px-6 py-10 text-center"
      data-testid="pick-thread"
    >
      <h2 className="font-display text-xl font-bold">
        {t("title", { n: listing.counts.needsReply })}
      </h2>
      <p className="mt-1.5 text-sm text-muted">{t("lead")}</p>
      {first ? (
        <LinkButton
          href={`/inbox?view=${listing.view}&thread=${first.id}`}
          variant="primary"
          className="mt-5"
        >
          {t("open", { name: called(first.guestName) })}
        </LinkButton>
      ) : null}
      <dl className="mt-8 grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2 text-start text-[13px] text-muted">
        {keys.map((k, i) => (
          <Fragment key={k.join()}>
            <dt className="flex justify-end gap-1">
              {k.map((x) => (
                <kbd
                  key={x}
                  className="rounded-md border border-border bg-surface-secondary px-1.5 py-0.5 font-sans text-[11px] font-semibold text-foreground"
                >
                  {x}
                </kbd>
              ))}
            </dt>
            <dd>{t(`keys.${i}`)}</dd>
          </Fragment>
        ))}
      </dl>
    </div>
  );
}

/** The conversation and, where the screen is wide enough, the stay beside it. */
async function OpenThread({
  open,
  back,
  words,
  stamp,
  me,
}: {
  open: ThreadView;
  back: string;
  words: Awaited<ReturnType<typeof threadWords>>;
  stamp: string;
  me: string;
}) {
  const t = await getTranslations("inbox");
  const tr = await getTranslations("replies");
  const who = await getTranslations("guests");
  const { named, called } = await guestNames();
  const locale = await getLocale();
  const { detail, guest } = open;
  const booking = detail.booking;
  const now = new Date();
  // what the team wrote about whoever this is, whichever stay it was
  const known = guest?.notes.map((n) => n.text) ?? [];
  const unwanted = guest?.unwanted?.by === "guest" ? guest.unwanted : null;
  // erased with the guest's data, and nobody has written since: there is nothing left to do here
  const gone = detail.erasedAt !== null && detail.messages.length === 0;
  const panel = {
    desk: open.desk,
    guestName: named(detail.guestName),
    guestLanguage: detail.triage?.language ?? detail.guestLanguage,
    previousStays: booking?.previousStays ?? 0,
    channel: channelLabel(providerLabel(detail.provider), t("direct")),
  };
  const newest = [...detail.messages].reverse()[0];
  return (
    <>
      <section
        className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-card border border-border bg-surface outline-none"
        data-testid="conversation"
        aria-label={t("threadRegion", { name: called(detail.guestName) })}
        tabIndex={-1}
        data-inbox-region
      >
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-default px-4 py-3 lg:px-5">
          <div className="min-w-0 flex-1 basis-full sm:basis-0">
            <Link href={back} className="mb-1 inline-block text-xs text-muted lg:hidden">
              <span aria-hidden="true" className="inline-block rtl:rotate-180">
                ←
              </span>{" "}
              {t("title")}
            </Link>
            <h2 className="flex min-w-0 items-center gap-2 text-base font-bold">
              {guest ? (
                <Link
                  href={`/reservations/guests/${guest.person}`}
                  dir="auto"
                  className="truncate hover:underline"
                  data-testid="guest-page"
                >
                  {named(detail.guestName)}
                </Link>
              ) : (
                <span dir="auto" className="truncate">
                  {named(detail.guestName)}
                </span>
              )}
              {unwanted ? (
                <Chip size="sm" color="danger" data-testid="unwanted-guest">
                  {who("barred")}
                </Chip>
              ) : null}
            </h2>
            {unwanted ? (
              <p className="mt-0.5 line-clamp-2 text-[13px] text-danger-soft-foreground wrap-anywhere">
                {asWritten([unwanted.why], locale)}
              </p>
            ) : null}
            <p
              className="mt-0.5 text-[13px] text-muted"
              data-testid="booking-sidebar"
              data-arrival={booking?.arrivalDate ?? ""}
              data-departure={booking?.departureDate ?? ""}
            >
              <Dotted
                parts={[
                  detail.propertyTitle,
                  booking
                    ? `${dayMonth(booking.arrivalDate, locale)}–${dayMonth(booking.departureDate, locale)}`
                    : t("inquiry"),
                  booking
                    ? t("nightsCount", {
                        n: nightsBetween(booking.arrivalDate, booking.departureDate),
                      })
                    : null,
                  t("viaChannel", { channel: panel.channel }),
                ]}
              />
            </p>
            {known.length > 0 ? (
              <p
                className="mt-0.5 line-clamp-2 text-[13px] wrap-anywhere"
                data-testid="about-guest"
              >
                {who("note", { note: asWritten(known, locale) })}
              </p>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {open.desk.stay ? <GuestPanelButton {...panel} /> : null}
            {gone ? null : <ThreadTools open={open} />}
          </div>
        </header>
        {detail.state !== "open" && !gone ? (
          // closing (E) is one click to undo, right where it happened
          <div
            className="flex flex-wrap items-center justify-between gap-2 border-b border-default bg-surface-secondary px-5 py-2.5 text-[13px]"
            data-testid="thread-closed"
          >
            <span>{t("closedBanner", { state: t(`states.${detail.state}`) })}</span>
            <form action={setThreadStateAction}>
              <input type="hidden" name="threadId" value={detail.id} />
              <input type="hidden" name="propertyId" value={detail.propertyId} />
              <input type="hidden" name="state" value="open" />
              <SubmitButton variant="secondary" size="sm" testId="undo-close">
                {t("reopen")}
              </SubmitButton>
            </form>
          </div>
        ) : null}
        {open.request ? (
          <>
            <AutoRefresh everyMs={3_000} active={open.request.state === "deciding"} />
            <RequestBar r={open.request} mayAnswer={open.mayAnswerRequest} />
          </>
        ) : null}
        {detail.erasedAt ? (
          <p
            className="border-b border-default px-5 py-2.5 text-[13px] text-muted"
            data-testid="talk-erased"
          >
            {who("one.erasedTalk", {
              date: dayMonthNear(
                dateThere(detail.erasedAt, open.timeZone),
                dateThere(now.toISOString(), open.timeZone),
                locale,
              ),
            })}
          </p>
        ) : null}
        {gone ? null : (
          <Conversation
            key={detail.id}
            threadId={detail.id}
            propertyId={detail.propertyId}
            propertyTitle={detail.propertyTitle}
            bookingId={detail.bookingId}
            guestFirstName={called(firstOf(detail.guestName))}
            providerLabel={providerLabel(detail.provider)}
            provider={detail.provider}
            byMail={writtenByMail(detail.provider)}
            templates={open.templates}
            canSend={detail.state !== "closed"}
            desk={open.desk}
            timeZone={open.timeZone}
            sendOptions={sendPresets(now, open.timeZone).map((o) => ({
              preset: o.preset,
              label: tr(`later.presets.${o.preset}`, {
                day: weekdayOf(o.date, locale),
                time: o.time,
              }),
            }))}
            newest={newest?.id ?? ""}
            fromTop={open.request?.state === "open"}
            presence={
              <Presence
                threadId={detail.id}
                stamp={stamp}
                others={detail.drafts
                  .filter((d) => d.userId !== me)
                  .map((d) => ({ name: d.name, ago: elapsed(d.at, now, locale) }))}
              />
            }
          >
            <ThreadMessages open={open} words={words} />
          </Conversation>
        )}
      </section>
      <GuestPanel
        {...panel}
        request={
          open.request ? (
            <RequestCard r={open.request} mayAnswer={open.mayAnswerRequest} within="aside" />
          ) : null
        }
      />
    </>
  );
}

/** Assign, close, snooze and tag: behind two buttons, because answering comes first. */
async function ThreadTools({ open }: { open: ThreadView }) {
  const t = await getTranslations("inbox");
  const locale = await getLocale();
  const { detail } = open;
  const ids = (
    <>
      <input type="hidden" name="threadId" value={detail.id} />
      <input type="hidden" name="propertyId" value={detail.propertyId} />
    </>
  );
  return (
    <>
      <details className="relative" data-assign>
        <summary className="inline-flex h-8 cursor-pointer list-none items-center rounded-full border border-border-control px-3 text-[13px] font-semibold pointer-coarse:h-11 [&::-webkit-details-marker]:hidden">
          {detail.assigneeId
            ? (open.users.find((u) => u.id === detail.assigneeId)?.name ?? t("assign"))
            : t("assign")}
        </summary>
        <form
          action={assignThreadAction}
          className="absolute end-0 top-full z-20 mt-1 flex w-64 flex-col gap-2 rounded-xl border border-border bg-surface p-3 shadow-float"
        >
          {ids}
          <Select
            name="assigneeId"
            label={t("assignee")}
            defaultValue={detail.assigneeId ?? ""}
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
          className="inline-flex h-8 w-8 cursor-pointer list-none items-center justify-center rounded-full border border-border-control text-sm pointer-coarse:h-11 pointer-coarse:w-11 [&::-webkit-details-marker]:hidden"
          aria-label={t("threadTools")}
          title={t("threadTools")}
        >
          <span aria-hidden="true">⋯</span>
        </summary>
        <div className="absolute end-0 top-full z-20 mt-1 flex w-72 flex-col gap-2 rounded-xl border border-border bg-surface p-3 shadow-float">
          {detail.state === "open" ? (
            <div className="flex flex-wrap gap-2">
              <form action={setThreadStateAction} data-close-thread>
                {ids}
                <input type="hidden" name="state" value="closed" />
                <input type="hidden" name="reason" value="resolved" />
                <SubmitButton variant="secondary" size="sm" testId="close-thread">
                  {t("close")}
                </SubmitButton>
              </form>
              {open.capabilities.noReplyNeeded ? (
                <form action={setThreadStateAction}>
                  {ids}
                  <input type="hidden" name="state" value="no_reply_needed" />
                  <SubmitButton variant="secondary" size="sm" testId="no-reply-needed">
                    {t("noReplyNeeded")}
                  </SubmitButton>
                </form>
              ) : null}
            </div>
          ) : (
            <form action={setThreadStateAction}>
              {ids}
              <input type="hidden" name="state" value="open" />
              <SubmitButton variant="secondary" size="sm" testId="reopen-thread">
                {t("reopen")}
              </SubmitButton>
            </form>
          )}
          {open.desk.settings.autoAnswer.on || detail.byHand ? (
            <AutoHere threadId={detail.id} propertyId={detail.propertyId} byHand={detail.byHand} />
          ) : null}
          <form action={snoozeThreadAction} className="flex flex-col gap-2">
            {ids}
            <p className="text-xs font-semibold">
              {t("snooze")}{" "}
              <span className="font-normal text-muted">
                · {t("snoozeZone", { zone: open.timeZone })}
              </span>
            </p>
            <div className="flex flex-wrap gap-2">
              {(["tomorrow", "next_week"] as const).map((preset) => (
                <SubmitButton
                  key={preset}
                  name="preset"
                  value={preset}
                  variant="secondary"
                  size="sm"
                  testId={`snooze-${preset}`}
                >
                  {t(`snoozePresets.${preset}`, {
                    day: weekdayOf(presetDate(preset, new Date(), open.timeZone), locale),
                    time: SNOOZE_TIME,
                  })}
                </SubmitButton>
              ))}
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
            {ids}
            <Input
              name="tags"
              defaultValue={detail.tags.join(", ")}
              placeholder={t("tags")}
              aria-label={t("tag")}
              className="min-w-0 flex-1"
              variant="secondary"
            />
            <SubmitButton variant="secondary" size="sm">
              {t("tag")}
            </SubmitButton>
          </form>
        </div>
      </details>
    </>
  );
}
