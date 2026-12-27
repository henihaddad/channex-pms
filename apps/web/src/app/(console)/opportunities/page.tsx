import { getLocale, getTranslations } from "next-intl/server";
import { ONE_PRESS_KINDS, type Opportunity, type OpportunityGroup, byText } from "@pms/core";
import Link from "@/components/link";
import {
  Alert,
  Card,
  Chip,
  EmptyState,
  LinkButton,
  PageHeader,
  Stat,
  SubmitButton,
} from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { channelNameOf } from "@/lib/channels";
import { dayInText, percent, roughMoney } from "@/lib/format";
import { wayThere } from "@/lib/opportunity-link";
import { guard } from "@/server/guard";
import {
  DO_ALL,
  opportunityView,
  seenAs,
  type OpportunityPress,
  type OpportunityView,
} from "@/server/opportunities";
import { withPermission } from "@/server/with-permission";
import { agoWords, type Say } from "../calendar/rules/words";
import { writeToGuestAction } from "../inbox/inbox.actions";
import { hideAction, takeAction, takeAllAction, undoAction } from "./opportunities.actions";
import { amounts, didWords, lineWords, whereWords } from "./words";

const load = withPermission<[string | undefined], OpportunityView>(
  "report:read",
  { scope: "organization", audit: false },
  (ctx, press) => opportunityView(ctx, press),
);

export async function generateMetadata() {
  const t = await getTranslations("opportunities");
  return { title: t("title") };
}

/** Rows before the rest folds away, and rows at all: the page is a to-do list, not a report. */
const SHOWN = 4;
const LISTED = 50;

type View = { view: OpportunityView; locale: string };

/**
 * Opportunities (spec 11 §11.8; owner-operators, property and revenue managers): what is worth
 * doing next, the money in it, one press that does it, the way back, and what came of it.
 */
export default async function OpportunitiesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const query = await searchParams;
  const [t, locale, view] = await Promise.all([
    getTranslations("opportunities"),
    getLocale(),
    guard(() => load(query.did)),
  ]);
  const page: View = { view, locale };
  return (
    <div className="flex flex-col gap-6" data-testid="opportunities">
      <PageHeader title={t("title")} description={t("lead")} />
      <Notice query={query} {...page} />
      {view.groups.length > 0 || view.done.length > 0 ? <Stats {...page} /> : null}
      {view.groups.map((g) => (
        <Group key={g.kind} group={g} {...page} />
      ))}
      {view.groups.length === 0 ? (
        <Card>
          <EmptyState
            title={t("empty.title")}
            description={t(view.listings.size === 0 ? "empty.new" : "empty.body")}
            action={<LinkButton href="/calendar">{t("empty.calendar")}</LinkButton>}
            data-testid="nothing-to-do"
          />
        </Card>
      ) : null}
      {view.done.length > 0 ? <Done {...page} /> : null}
      {view.listings.size > 0 ? (
        <p className="max-w-prose text-[13px] leading-relaxed text-muted">{t("source")}</p>
      ) : null}
    </div>
  );
}

async function Stats({ view, locale }: View) {
  const t = await getTranslations("opportunities");
  const nights = view.came.reduce((n, c) => n + c.nights, 0);
  const came = view.came.map((c) => ({ currency: c.currency, amountMinor: c.minor }));
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
      {view.free.nights > 0 ? (
        <Stat
          label={t("stat.free")}
          value={t("upTo", { amount: amounts(view.free.totals, locale) })}
          hint={t("stat.freeHint", { n: view.free.nights })}
          testId="stat-free"
        />
      ) : null}
      {view.owed.guests > 0 ? (
        <Stat
          label={t("stat.owed")}
          value={amounts(view.owed.totals, locale)}
          hint={t("stat.owedHint", { n: view.owed.guests })}
        />
      ) : null}
      <Stat
        label={t("stat.came")}
        value={nights > 0 ? amounts(came, locale) : "—"}
        hint={nights > 0 ? t("stat.cameHint", { n: nights }) : t("stat.cameNone")}
        className={nights > 0 ? "max-sm:col-span-2" : "max-sm:hidden"}
        testId="stat-came"
      />
    </div>
  );
}

const onePress = (o: Pick<Opportunity, "kind">): boolean =>
  (ONE_PRESS_KINDS as readonly string[]).includes(o.kind);

async function Group({ group, view, locale }: View & { group: OpportunityGroup }) {
  const t = await getTranslations("opportunities");
  const { kind, items } = group;
  const listed = items.slice(0, LISTED);
  const total = amounts(group.totals, locale);
  const press = onePress(group.items[0]!);
  const rows = "divide-y divide-border [&>li:first-child]:pt-0";
  const row = (o: Opportunity) => <Row key={o.key} o={o} view={view} locale={locale} />;
  const chance = items[0]!.chancePct;
  return (
    <Card
      id={kind}
      data-testid={`group-${kind}`}
      className="scroll-mt-24"
      title={
        <span className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
          {t(`kind.${kind}.title`)}
          <span className="text-sm font-semibold text-muted tabular-nums">
            {kind === "rules" || !total
              ? null
              : kind === "unpaid"
                ? total
                : kind.startsWith("channel")
                  ? t("aMonth", { amount: total })
                  : t("upTo", { amount: total })}
          </span>
        </span>
      }
      description={
        <>
          {t(`kind.${kind}.why`)}
          {kind === "soon" && chance !== null ? (
            <> {t("kind.soon.chance", { pct: percent(chance, { ratio: false, locale }) })}</>
          ) : null}
          {view.canRule && (kind === "soon" || kind === "busy") ? (
            <>
              {" "}
              <Link
                href={`/calendar/rules/new?template=${kind === "soon" ? "last_minute" : "filling_up"}`}
                className="font-semibold text-accent hover:underline"
              >
                {t(`kind.${kind}.rule`)}
              </Link>
            </>
          ) : null}
        </>
      }
      actions={
        press && view.canAct && items.length > 1 ? (
          <form action={takeAllAction}>
            {items.slice(0, DO_ALL).map((o) => (
              <input key={o.key} type="hidden" name="seen" value={seenAs(o)} />
            ))}
            <SubmitButton
              variant="secondary"
              size="sm"
              pendingLabel={t("working")}
              testId={`take-all-${kind}`}
            >
              {items.length > DO_ALL ? t("firstN", { n: DO_ALL }) : t("all", { n: items.length })}
            </SubmitButton>
          </form>
        ) : undefined
      }
    >
      <ul className={cn(rows, listed.length <= SHOWN && "[&>li:last-child]:pb-0")}>
        {listed.slice(0, SHOWN).map(row)}
      </ul>
      {listed.length > SHOWN ? (
        <details className="group/more border-t border-border">
          <summary className="cursor-pointer pt-3.5 text-sm font-semibold text-accent group-open/more:sr-only">
            {t("showAll", { n: items.length })}
          </summary>
          <ul className="divide-y divide-border [&>li:last-child]:pb-0">
            {listed.slice(SHOWN).map(row)}
          </ul>
          {items.length > LISTED ? (
            <p className="pt-3 text-sm text-muted">{t("rest", { n: items.length - LISTED })}</p>
          ) : null}
        </details>
      ) : null}
    </Card>
  );
}

async function Row({ o, view, locale }: View & { o: Opportunity }) {
  const t = await getTranslations("opportunities");
  const say = t as unknown as Say;
  const listing = view.listings.get(o.propertyId)!;
  const room = o.roomTypeId ? view.roomTypes.get(o.roomTypeId) : undefined;
  const line = lineWords(o, view, say, locale);
  const place = room ? `${listing.title} · ${room}` : listing.title;
  // these say their amount in the line, with what it means
  const amount = ["rules", "channel_off", "channel_missing"].includes(o.kind)
    ? null
    : roughMoney(o.amountMinor, o.currency, locale);
  return (
    <li
      data-testid="opportunity"
      data-key={o.key}
      className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2.5 py-3.5 sm:grid-cols-[minmax(0,1fr)_auto_auto]"
    >
      <div className="min-w-0 text-sm">
        <p className="truncate font-semibold">
          <Link
            href={`/calendar?propertyId=${o.propertyId}${o.nights[0] ? `&from=${o.nights[0]}` : ""}`}
            className="hover:underline"
          >
            {listing.title}
          </Link>
          {room ? <span className="font-normal text-muted"> · {room}</span> : null}
        </p>
        <p className="mt-0.5 text-[13px] text-muted">{line}</p>
      </div>
      <span className="self-start text-sm font-semibold tabular-nums sm:self-center">{amount}</span>
      <div className="col-span-2 flex items-center justify-between gap-1.5 sm:col-span-1 sm:justify-end">
        <Act o={o} view={view} />
        {view.canAct ? (
          <form action={hideAction} className="flex">
            <input type="hidden" name="key" value={o.key} />
            <input type="hidden" name="propertyId" value={o.propertyId} />
            <SubmitButton
              variant="ghost"
              size="sm"
              className="px-2"
              testId="hide-opportunity"
              aria-label={t("hide", { what: `${place}, ${line}` })}
            >
              <span aria-hidden="true" title={t("hideTip")}>
                ✕
              </span>
            </SubmitButton>
          </form>
        ) : null}
      </div>
    </li>
  );
}

/** The one thing to do about it: a press that writes, or the screen where it is done. */
async function Act({ o, view }: { o: Opportunity; view: OpportunityView }) {
  const t = await getTranslations("opportunities");
  if (onePress(o)) {
    if (!view.canAct) return null;
    const n = o.nights.length;
    return (
      <form action={takeAction}>
        <input type="hidden" name="seen" value={seenAs(o)} />
        <input type="hidden" name="propertyId" value={o.propertyId} />
        <SubmitButton size="sm" pendingLabel={t("working")} testId="take-opportunity">
          {t(`kind.${o.kind}.act` as "kind.gap.act", { n, nights: t("nights", { n }) })}
        </SubmitButton>
      </form>
    );
  }
  const f = o.facts;
  if (f.kind === "extend") {
    if (!view.canWrite) return null;
    const name = view.guests.get(f.bookingId)?.first;
    return (
      <form action={writeToGuestAction}>
        <input type="hidden" name="bookingId" value={f.bookingId} />
        <input type="hidden" name="propertyId" value={o.propertyId} />
        <input type="hidden" name="write" value="stay-on" />
        <SubmitButton size="sm" pendingLabel={t("working")} testId="write-to-guest">
          {name ? t("kind.extend.actName", { name }) : t("kind.extend.act")}
        </SubmitButton>
      </form>
    );
  }
  const label = t(`kind.${o.kind}.act` as "kind.channel_missing.act", {
    channel: f.kind === "channel_missing" ? channelNameOf(f.channel) : "",
  });
  return (
    <LinkButton
      href={wayThere(o)}
      size="sm"
      variant={o.kind === "weekend" || o.kind === "rules" ? "primary" : "secondary"}
      data-testid="open-opportunity"
    >
      {label}
    </LinkButton>
  );
}

/** What the last press did, from the address its action sent the browser to. */
async function Notice({
  query,
  view,
  locale,
}: View & { query: Record<string, string | undefined> }) {
  const t = await getTranslations("opportunities");
  const { press } = view;
  if (query.undone)
    return (
      <Alert tone="success" data-testid="opportunity-notice">
        {t("notice.undone")}
      </Alert>
    );
  if (query.gone) return <Alert tone="info">{t("notice.gone")}</Alert>;
  if (!press || press.undone) return null;
  const changed = Math.max(0, Number.parseInt(query.changed ?? "0", 10) || 0);
  const until = press.items[0]!.hiddenUntil;
  const said =
    press.decision === "hidden"
      ? [until ? t("notice.hiddenUntil", { day: dayInText(until, locale) }) : t("notice.hidden")]
      : [
          t("notice.did", {
            what: didWords(press, view, t as unknown as Say, locale),
            where: whereWords(press, t as unknown as Say),
          }),
          t("notice.sent"),
          ...(changed > 0 ? [t("notice.changed", { n: changed })] : []),
        ];
  return (
    <Alert
      tone={press.decision === "hidden" ? "default" : "success"}
      data-testid="opportunity-notice"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <span>{said.join(" ")}</span>
        <Undo press={press} label={t("notice.undo")} />
      </div>
    </Alert>
  );
}

const Undo = ({ press, label }: { press: OpportunityPress; label: string }) => (
  <form action={undoAction} className="shrink-0">
    <input type="hidden" name="press" value={press.id} />
    <SubmitButton variant="secondary" size="sm" testId="undo-opportunity">
      {label}
    </SubmitButton>
  </form>
);

/** The last presses, with the nights that sold afterwards. */
async function Done({ view, locale }: View) {
  const t = await getTranslations("opportunities");
  const say = t as unknown as Say;
  const now = new Date();
  const today = [...view.listings.values()].map((l) => l.today).sort(byText)[0] ?? "";
  return (
    <Card title={t("done.title")} data-testid="done-opportunities">
      <ul className="divide-y divide-border">
        {view.done.map((p) => {
          const total = p.items.reduce((n, r) => n + r.nights.length, 0);
          const sold = p.items.reduce((n, r) => n + r.soldNights, 0);
          const earned = new Map<string, number>();
          for (const r of p.items)
            earned.set(r.currency, (earned.get(r.currency) ?? 0) + r.soldMinor);
          const ahead = p.items.some((r) => (r.nights.at(-1) ?? "") >= today);
          return (
            <li
              key={p.id}
              className="flex items-center justify-between gap-4 py-3.5 text-sm first:pt-0 last:pb-0"
            >
              <div className="min-w-0">
                <p className="truncate font-semibold">
                  {didWords(p, view, say, locale)}
                  <span className="font-normal text-muted"> · {whereWords(p, say)}</span>
                </p>
                <p className="mt-0.5 text-[13px] text-muted">
                  {agoWords(p.at, now, locale)}
                  {" · "}
                  {t("done.sold", {
                    sold,
                    total,
                    amount: amounts(
                      [...earned].map(([currency, amountMinor]) => ({ currency, amountMinor })),
                      locale,
                    ),
                  })}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {sold > 0 ? (
                  <Chip color="success" size="sm">
                    {t("nights", { n: sold })}
                  </Chip>
                ) : null}
                {view.canAct && ahead && p.kind !== "extend" ? (
                  <Undo press={p} label={t("notice.undo")} />
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
