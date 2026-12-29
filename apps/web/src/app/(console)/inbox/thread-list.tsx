import { getLocale, getTranslations } from "next-intl/server";
import type { InboxView } from "@pms/core";
import type { ThreadRow } from "@pms/db";
import { Dotted } from "@/components/dotted";
import Link from "@/components/link";
import { Chip, EmptyState, LinkButton, cn } from "@/components/ui";
import { channelLabel, clock, colon, dateThere, dayMonth, languageName } from "@/lib/format";
import { guestNames } from "@/server/guest-name";
import { providerLabel } from "@/server/inbox";
import type { InboxListing } from "./inbox.actions";
import { InboxFilter } from "./inbox-filter";
import type { ThreadWords } from "./words";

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

/** At most this many asks per row; the rest are counted, because a list is for scanning. */
const ASKS_SHOWN = 2;

const pill = (active: boolean, tone: "amber" | "plain") =>
  cn(
    "inline-flex h-8 shrink-0 items-center rounded-full px-3 text-[13px] font-semibold whitespace-nowrap transition-colors",
    active
      ? "bg-foreground text-background"
      : tone === "amber"
        ? "bg-warning-soft text-warning-soft-foreground"
        : "border border-border-control text-muted hover:text-foreground",
  );

/** What a conversation is about at a glance: the asks, the language, and what is already under way. */
async function Marks({ r, me }: { r: ThreadRow; me: string }) {
  const t = await getTranslations("replies");
  const locale = await getLocale();
  const asks = r.sla.needsReply ? (r.triage?.asks ?? []) : [];
  const other = r.drafts.find((d) => d.userId !== me);
  const mine = r.drafts.some((d) => d.userId === me);
  const foreign =
    r.sla.needsReply && r.triage?.language && r.triage.language !== locale
      ? r.triage.language
      : null;
  if (
    asks.length === 0 &&
    !other &&
    !mine &&
    !foreign &&
    !r.scheduledReplyAt &&
    !r.autoAnswerAt &&
    r.tags.length === 0
  )
    return null;
  const color =
    r.triage?.urgency === "now" ? "danger" : r.triage?.urgency === "today" ? "warning" : "default";
  const at = (iso: string): string =>
    `${dayMonth(dateThere(iso, r.timezone), locale)}, ${clock(iso, r.timezone, locale)}`;
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1" data-testid="thread-marks">
      {asks.slice(0, ASKS_SHOWN).map((a, i) => (
        // the most pressing ask is first and carries the colour; its words carry the meaning
        <Chip key={`${a.kind}${a.problem ?? ""}`} size="sm" color={i === 0 ? color : "default"}>
          {a.problem ? t(`problems.${a.problem}`) : t(`asks.${a.kind}`)}
          {a.time ? ` ${a.time}` : ""}
        </Chip>
      ))}
      {asks.length > ASKS_SHOWN ? (
        <span className="text-xs text-muted">
          {t("list.more", { n: asks.length - ASKS_SHOWN })}
        </span>
      ) : null}
      {r.scheduledReplyAt ? (
        <Chip size="sm" color="info">
          {t("list.leaves", { when: at(r.scheduledReplyAt) })}
        </Chip>
      ) : null}
      {r.autoAnswerAt ? (
        <Chip size="sm" color="info">
          {t("list.auto", { when: clock(r.autoAnswerAt, r.timezone, locale) })}
        </Chip>
      ) : null}
      {other ? (
        <Chip size="sm" color="warning">
          {t("list.draftBy", { name: other.name.split(" ")[0] ?? other.name })}
        </Chip>
      ) : mine ? (
        <Chip size="sm">{t("list.yourDraft")}</Chip>
      ) : null}
      {r.tags.map((tag) => (
        <Chip key={tag} size="sm">
          {tag}
        </Chip>
      ))}
      {foreign ? (
        <span
          className="ms-auto text-[11px] font-bold tracking-wide text-muted uppercase"
          title={languageName(foreign, locale)}
        >
          <span aria-hidden="true">{foreign}</span>
          <span className="sr-only">{languageName(foreign, locale)}</span>
        </span>
      ) : null}
    </div>
  );
}

/** The conversations, the one that cannot wait first (spec 09 §9.1, §9.2a). */
export async function ThreadList({
  listing,
  selected,
  query,
  property,
  words,
}: {
  listing: InboxListing;
  selected: string | null;
  query: string;
  property: string;
  words: ThreadWords;
}) {
  const [t, locale] = await Promise.all([getTranslations("inbox"), getLocale()]);
  const { named } = await guestNames();
  const keep = `${property ? `&property=${property}` : ""}${query ? `&q=${encodeURIComponent(query)}` : ""}`;
  const qs = (view: string) => `/inbox?view=${view}${keep}${selected ? `&thread=${selected}` : ""}`;
  const searching = query !== "" || property !== "";
  return (
    <section
      className={cn(
        "flex min-h-0 min-w-0 flex-col overflow-hidden rounded-card border border-border bg-surface outline-none",
        selected ? "hidden lg:flex" : "",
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
              aria-current={listing.view === v ? "true" : undefined}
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
      <InboxFilter
        key={`${query}|${property}`}
        view={listing.view}
        query={query}
        property={property}
        properties={listing.properties}
      />
      {searching ? (
        <p className="border-b border-default px-4 py-2 text-xs text-muted">
          <Link
            href={`/inbox?view=${listing.view}`}
            className="font-semibold text-foreground underline"
          >
            {t("clearSearch")}
          </Link>
        </p>
      ) : null}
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
      {/* `relative`: text for screen readers inside would otherwise stretch the page below the list */}
      <ul className="relative flex min-h-0 flex-1 flex-col overflow-y-auto">
        {listing.rows.map((r) => {
          const current = selected === r.id;
          return (
            <li key={r.id}>
              <Link
                href={`/inbox?view=${listing.view}&thread=${r.id}${keep}`}
                className={cn(
                  "block border-b border-default border-s-[3px] px-4 py-3.5 transition-colors hover:bg-surface-secondary",
                  current ? "border-s-accent bg-selected" : "border-s-transparent",
                )}
                aria-current={current ? "true" : undefined}
                data-testid="thread-row"
                data-unread={r.unreadCount}
              >
                <div className="flex items-baseline justify-between gap-2.5">
                  <span className="inline-flex min-w-0 items-center gap-1.5">
                    <strong
                      dir="auto"
                      className={cn(
                        "truncate text-sm",
                        r.unreadCount > 0 ? "font-bold" : "font-medium",
                      )}
                    >
                      {named(r.guestName)}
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
                        <span className="sr-only">{t("unreadCount", { n: r.unreadCount })}</span>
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
                        {words.sla(r.sla)}
                      </Chip>
                      {words.when(r.lastInboundAt, r.timezone)}
                    </span>
                  ) : (
                    <span className="shrink-0 text-xs text-muted">
                      {words.when(r.lastMessageAt, r.timezone)}
                    </span>
                  )}
                </div>
                <p className="mt-0.5 truncate text-[13px] text-muted">
                  <Dotted
                    parts={[
                      r.propertyTitle,
                      channelLabel(providerLabel(r.provider), t("direct")),
                      words.stay(r.arrivalDate, r.departureDate, r.timezone),
                      r.assigneeName,
                      r.state !== "open" ? t(`states.${r.state}`) : null,
                    ]}
                  />
                </p>
                <p
                  dir="auto"
                  className={cn(
                    "mt-1 truncate text-[13px]",
                    r.previewBy === "guest" ? "text-foreground" : "text-muted",
                  )}
                >
                  {r.previewBy === "staff"
                    ? t("row.you") + colon(locale)
                    : r.previewBy === "automation"
                      ? t("automation") + colon(locale)
                      : ""}
                  {words.said(r.preview) || (r.previewFile ? t(`file.${r.previewFile}`) : "")}
                </p>
                <Marks r={r} me={listing.me} />
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
