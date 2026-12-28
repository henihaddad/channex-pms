"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useLocale, useTranslations } from "next-intl";
import {
  opportunityCards,
  type Opportunity,
  type OpportunityCard,
  type OpportunityLine,
} from "@pms/core";
import Link from "@/components/link";
import {
  cardItems,
  cardMoney,
  cardTitle,
  cardWhy,
  lineText,
  linkText,
  nightRange,
} from "@/components/opportunity-text";
import { Alert, announce, Button, Card, LinkButton } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import {
  applyOpportunitiesAction,
  applyOpportunityAction,
  putAsideAction,
  restoreOpportunityAction,
  undoOpportunitiesAction,
  undoOpportunityAction,
} from "./opportunities.actions";

interface Note {
  tone: "success" | "error";
  text: string;
  /** What can still be done about it: take it back, or make "not now" final. */
  steps: Array<{ label: string; run: () => Promise<Note> }>;
}

const SHOWN = 3;
const add = (xs: readonly Opportunity[]): number => xs.reduce((n, o) => n + (o.valueMinor ?? 0), 0);

/**
 * The opportunities as cards (spec 11 §11.8): the money first, then what it is, why, and one
 * button. Gaps can be left out one by one, so "all" never means more than was looked at.
 */
export function OpportunityCards({
  cards,
  today,
  mayFix = true,
  compact = false,
}: {
  cards: OpportunityCard[];
  today: string;
  /** Whoever only reads sees what each thing is worth, without the buttons that change prices. */
  mayFix?: boolean;
  /** The home page's version: titles and buttons, the details are one click away. */
  compact?: boolean;
}) {
  const t = useTranslations("opportunities");
  const locale = useLocale();
  const [note, setNote] = useState<Note | null>(null);
  const [acting, setActing] = useState<string | null>(null);
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const [busy, start] = useTransition();
  const noteRef = useRef<HTMLDivElement>(null);
  // the button that was pressed is gone once the list refreshes: keep the keyboard on the answer
  useEffect(() => {
    if (note) noteRef.current?.focus();
  }, [note]);

  const failed: Note = { tone: "error", text: t("note.failed"), steps: [] };
  const act = (id: string, step: () => Promise<Note>) => {
    setActing(id);
    start(async () => {
      const next = await step().catch(() => failed);
      setNote(next);
      announce(next.text);
    });
  };

  const apply = async (
    kind: Opportunity["kind"],
    items: readonly Opportunity[],
    propertyId?: string,
  ): Promise<Note> => {
    const keys = items.map((o) => o.key);
    const r = await (propertyId
      ? applyOpportunityAction({ propertyId, keys })
      : applyOpportunitiesAction({ keys }));
    if (!r.ok) return failed;
    if (r.fixed === 0) return { tone: "success", text: t("note.nothing"), steps: [] };
    const { operations } = r;
    return {
      tone: "success",
      text: [
        t(`note.${kind}` as "note.blocked_nights", { n: r.nights }),
        r.gone > 0 ? t("note.gone", { n: r.gone }) : null,
      ]
        .filter(Boolean)
        .join(" "),
      steps: [
        {
          label: t("undo"),
          run: async () => {
            const [one] = operations;
            const u = await (operations.length === 1 && one
              ? undoOpportunityAction(one)
              : undoOpportunitiesAction({ operations }));
            return u.ok ? { tone: "success", text: t("note.undone"), steps: [] } : failed;
          },
        },
      ],
    };
  };

  const aside = async (propertyId: string, keys: string[]): Promise<Note> => {
    const r = await putAsideAction({ propertyId, keys, how: "later" });
    if (!r.ok) return failed;
    const back = {
      label: t("undo"),
      run: async (): Promise<Note> => {
        const u = await restoreOpportunityAction({ propertyId, keys });
        return u.ok ? { tone: "success", text: t("note.back"), steps: [] } : failed;
      },
    };
    const never = {
      label: t("never"),
      run: async (): Promise<Note> => {
        // it is off the list already, so it is brought back for the moment it takes to say so
        await restoreOpportunityAction({ propertyId, keys });
        const u = await putAsideAction({ propertyId, keys, how: "never" });
        return u.ok ? { tone: "success", text: t("note.never"), steps: [back] } : failed;
      },
    };
    return { tone: "success", text: t("note.later"), steps: [never, back] };
  };

  const button = (
    id: string,
    label: string,
    run: () => Promise<Note>,
    look: { variant?: "primary" | "secondary" | "soft"; disabled?: boolean; testId: string },
  ) => (
    <Button
      size="sm"
      variant={look.variant ?? "primary"}
      disabled={busy || look.disabled}
      onClick={() => act(id, run)}
      data-testid={look.testId}
    >
      {busy && acting === id ? t("working") : label}
    </Button>
  );

  return (
    <div className="flex flex-col gap-4">
      {note ? (
        <Alert
          ref={noteRef}
          tabIndex={-1}
          tone={note.tone}
          live={false}
          data-testid="opportunity-note"
          className="outline-none"
        >
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <span className="min-w-0 flex-1 basis-60">{note.text}</span>
            {note.steps.map((s, i) => (
              <span key={s.label}>
                {button(`note-${String(i)}`, s.label, s.run, {
                  variant: "secondary",
                  testId: `note-step-${String(i)}`,
                })}
              </span>
            ))}
          </div>
        </Alert>
      ) : null}
      {compact ? (
        <ul className="divide-y divide-border" data-testid="opportunity-home">
          {cards.map((card) => (
            <li
              key={card.kind}
              data-testid={`opportunity-${card.kind}`}
              className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0"
            >
              <span className="min-w-0 flex-1 basis-52">
                <Link
                  href={`/opportunities#${card.kind}`}
                  className="text-sm font-semibold text-foreground hover:underline"
                >
                  {cardTitle(card, t)}
                </Link>
                {card.totals.length > 0 ? (
                  <span className="block text-sm text-muted tabular-nums">
                    <strong className="font-semibold text-foreground">
                      {cardMoney(card, locale)}
                    </strong>{" "}
                    {t(`value.${card.value ?? "asking"}`)}
                  </span>
                ) : null}
              </span>
              {card.fixable ? (
                button(card.kind, fixText(card, t), () => apply(card.kind, cardItems(card)), {
                  variant: "soft",
                  testId: `fix-${card.kind}`,
                })
              ) : (
                <LinkButton size="sm" variant="secondary" href={`/opportunities#${card.kind}`}>
                  {linkText({ items: cardItems(card) }, card.kind, t)}
                </LinkButton>
              )}
            </li>
          ))}
        </ul>
      ) : (
        cards.map((card) => (
          <FullCard
            key={card.kind}
            card={card}
            today={today}
            mayFix={mayFix}
            left={left}
            toggle={(key) => {
              const next = new Set(left);
              if (!next.delete(key)) next.add(key);
              setLeft(next);
            }}
            fix={(items, label, propertyId) =>
              button(
                propertyId ? (items[0]?.key ?? "none") : card.kind,
                label,
                () => apply(card.kind, items, propertyId),
                {
                  variant: propertyId ? "soft" : "primary",
                  disabled: items.length === 0,
                  testId: propertyId ? "fix-line" : `fix-${card.kind}`,
                },
              )
            }
            later={(line) => (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                aria-label={t("laterFor", { name: line.listing })}
                onClick={() =>
                  act(`later-${line.items[0]?.key ?? ""}`, () =>
                    aside(
                      line.propertyId,
                      line.items.map((o) => o.key),
                    ),
                  )
                }
                data-testid="not-now"
              >
                {t("later")}
              </Button>
            )}
          />
        ))
      )}
    </div>
  );
}

type T = ReturnType<typeof useTranslations<"opportunities">>;

/** The number on the button is the number it changes: nights where it opens them, else listings. */
function fixText(card: Pick<OpportunityCard, "kind" | "lines">, t: T): string {
  const items = card.lines.flatMap((l) => l.items);
  const nights = card.kind === "blocked_nights" || card.kind === "closed_nights";
  return t(`cards.${card.kind}.fix` as "cards.blocked_nights.fix", {
    n: nights ? items.reduce((n, o) => n + Number(o.detail.nights ?? 0), 0) : items.length,
    off: Number(items[0]?.detail.off ?? 0),
  });
}

function FullCard({
  card,
  today,
  mayFix,
  left,
  toggle,
  fix,
  later,
}: {
  card: OpportunityCard;
  today: string;
  mayFix: boolean;
  left: ReadonlySet<string>;
  toggle: (key: string) => void;
  fix: (items: Opportunity[], label: string, propertyId?: string) => React.ReactNode;
  later: (line: OpportunityLine) => React.ReactNode;
}) {
  const t = useTranslations("opportunities");
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const chosen = cardItems(card).filter((o) => !left.has(o.key));
  // the figures follow the gaps that are ticked, by the same arithmetic as the whole list
  const now = opportunityCards(chosen, today)[0] ?? card;
  const lines = open ? card.lines : card.lines.slice(0, SHOWN);
  const more = card.lines.length - SHOWN;
  const gaps = card.kind === "blocked_nights" || card.kind === "closed_nights";
  return (
    <Card id={card.kind} data-testid={`opportunity-${card.kind}`} className="scroll-mt-24">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:gap-6">
        {card.totals.length > 0 ? (
          <div className="shrink-0 sm:w-40">
            <p
              className="font-display text-2xl leading-tight font-bold tabular-nums"
              data-testid="opportunity-value"
            >
              {cardMoney(now, locale)}
            </p>
            <p className="text-xs text-muted">{t(`value.${card.value ?? "asking"}`)}</p>
          </div>
        ) : null}
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-bold">{cardTitle(now, t)}</h2>
          <p className="mt-1 max-w-prose text-sm leading-relaxed text-muted">{cardWhy(card, t)}</p>
        </div>
        {card.fixable && mayFix ? <div>{fix(chosen, fixText(now, t))}</div> : null}
      </div>
      <ul className="mt-4 divide-y divide-border border-t border-border sm:grid sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:gap-x-4">
        {lines.map((line) => {
          const picked = line.items.filter((o) => !left.has(o.key));
          const [first] = line.items;
          const single = card.lines.length === 1;
          return (
            <li
              key={`${line.propertyId}|${line.listing}`}
              data-testid="opportunity-line"
              className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-3 py-3.5 sm:col-span-full sm:grid-cols-subgrid sm:items-center"
            >
              <div className={cn("min-w-0", single && "col-span-2")}>
                <p className="text-sm">
                  <Link
                    href={
                      gaps || card.kind === "behind_others"
                        ? `/calendar?propertyId=${line.propertyId}&from=${first?.by ?? today}`
                        : `/properties/${line.propertyId}`
                    }
                    className="block font-semibold text-foreground hover:underline sm:inline"
                  >
                    <bdi>{line.listing}</bdi>
                  </Link>{" "}
                  <span className="text-muted">
                    {lineText(
                      { ...line, items: picked.length > 0 ? picked : line.items },
                      card.kind,
                      t,
                      locale,
                      today,
                    ).join(" · ")}
                  </span>
                </p>
                {gaps ? (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {line.items.map((o) => {
                      const dates = nightRange(String(o.detail.from), String(o.detail.to), locale);
                      const on = !left.has(o.key);
                      const look = cn(
                        "rounded-full border px-2.5 py-1 text-xs font-medium tabular-nums transition-colors",
                        on
                          ? "border-transparent bg-accent-soft text-accent-soft-foreground"
                          : "border-border-control bg-surface text-muted line-through",
                      );
                      if (!mayFix)
                        return (
                          <span key={o.key} className={look} data-testid="gap">
                            {dates}
                          </span>
                        );
                      return (
                        <button
                          key={o.key}
                          type="button"
                          aria-pressed={on}
                          title={t("pickNight", { dates })}
                          onClick={() => toggle(o.key)}
                          data-testid="gap"
                          className={cn(look, "pointer-coarse:min-h-9")}
                        >
                          {dates}
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </div>
              {single ? null : (
                <span className="text-end text-sm font-semibold tabular-nums">
                  {line.valueMinor !== null
                    ? cardMoney(
                        {
                          ...card,
                          totals: [{ currency: line.currency, valueMinor: add(picked) }],
                        },
                        locale,
                      )
                    : null}
                </span>
              )}
              <div className="col-span-2 flex flex-wrap items-center gap-2 empty:hidden sm:col-span-1 sm:justify-end">
                {!mayFix ? null : card.fixable ? (
                  <>
                    {first?.fix.type === "smart_prices" || first?.fix.type === "discount" ? (
                      <LinkButton
                        size="sm"
                        variant="secondary"
                        href={
                          first.fix.type === "smart_prices"
                            ? `/calendar/smart-pricing/${first.fix.ratePlanId}#changes`
                            : "/calendar/smart-pricing"
                        }
                      >
                        {linkText(line, card.kind, t)}
                      </LinkButton>
                    ) : null}
                    {single
                      ? null
                      : fix(
                          picked,
                          fixText({ kind: card.kind, lines: [{ ...line, items: picked }] }, t),
                          line.propertyId,
                        )}
                  </>
                ) : first?.fix.type === "link" ? (
                  <LinkButton size="sm" variant="secondary" href={first.fix.href}>
                    {linkText(line, card.kind, t)}
                  </LinkButton>
                ) : null}
                {mayFix ? later(line) : null}
              </div>
            </li>
          );
        })}
      </ul>
      {more > 0 ? (
        <Button
          size="sm"
          variant="ghost"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="-ms-3 mt-1"
        >
          {open ? t("fewerListings") : t("moreListings", { n: more })}
        </Button>
      ) : null}
    </Card>
  );
}
