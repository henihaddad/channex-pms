"use client";

import { useId, useState } from "react";
import { isNightKind } from "@pms/core";
import { Dotted } from "@/components/dotted";
import Link from "@/components/link";
import { Button, Card, LinkButton, Textarea } from "@/components/ui";
import { channelLabel, languageName, roughMoney } from "@/lib/format";
import {
  called,
  connectAt,
  DO_ALL,
  lineWords,
  lookAt,
  pressedFor,
  worth,
} from "@/lib/opportunity-words";
import { placeName } from "@/lib/place";
import type { OpportunityView, Spotted, SpottedGroup } from "@/server/opportunities";
import { useDoing, useWords } from "./doing";

/** Rows before the rest folds away: the page is a to-do list, not a report. */
const SHOWN = 4;

type Can = OpportunityView["can"];

/** One kind of thing worth doing: what it is, what it is worth at most, and where. */
export function OpportunityGroup({ group: g, can }: { group: SpottedGroup; can: Can }) {
  const { t, say, locale } = useWords();
  const { busy, take } = useDoing();
  const [all, setAll] = useState(false);
  const rows = useId();
  const amount = worth(g.kind, g.totals, say, locale);
  const shown = all ? g.items : g.items.slice(0, SHOWN);
  const more = g.count - g.items.length;
  return (
    <Card
      id={g.kind}
      data-testid={`group-${g.kind}`}
      className="scroll-mt-24"
      title={
        <span className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
          {t(`kind.${g.kind}.title`)}
          {amount ? (
            <span className="text-sm font-semibold text-muted tabular-nums">{amount}</span>
          ) : null}
        </span>
      }
      description={t(`kind.${g.kind}.why`)}
      actions={
        isNightKind(g.kind) && can.change && g.items.length > 1 ? (
          <Button
            variant="secondary"
            size="sm"
            disabled={busy}
            onClick={() => take(g.items.slice(0, DO_ALL))}
            data-testid={`take-all-${g.kind}`}
          >
            {g.count > DO_ALL ? t("firstFew", { n: DO_ALL }) : t("all", { n: g.count })}
          </Button>
        ) : undefined
      }
    >
      {/* one grid for all rows, so the amounts stand below each other whatever a button says */}
      <ul
        id={rows}
        className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 divide-y divide-border/70 sm:grid-cols-[minmax(0,1fr)_auto_auto]"
      >
        {shown.map((o) => (
          <Row key={o.key} o={o} can={can} />
        ))}
      </ul>
      {g.items.length > SHOWN ? (
        <Button
          variant="ghost"
          size="sm"
          className="-ms-3 mt-2"
          aria-expanded={all}
          aria-controls={rows}
          onClick={() => setAll(!all)}
          data-testid={`show-all-${g.kind}`}
        >
          {all ? t("showFewer") : t("showAll", { n: g.items.length })}
        </Button>
      ) : null}
      {all && more > 0 ? <p className="mt-2 text-sm text-muted">{t("rest", { n: more })}</p> : null}
    </Card>
  );
}

function Row({ o, can }: { o: Spotted; can: Can }) {
  const { t, say, locale } = useWords();
  const { busy, hide } = useDoing();
  const [writing, setWriting] = useState(false);
  const panel = useId();
  const line = lineWords(o, say, locale);
  return (
    <li
      className="col-span-full grid grid-cols-subgrid items-center gap-y-2.5 py-3.5 first:pt-0 last:pb-0"
      data-testid="opportunity"
      data-key={o.key}
    >
      <div className="min-w-0 text-sm">
        <h3 className="truncate font-sans font-semibold">
          <Link href={lookAt(o)} className="hover:underline">
            <bdi>{o.place}</bdi>
          </Link>
          {o.room ? (
            <span className="font-normal text-muted">
              {" · "}
              <bdi>{o.room}</bdi>
            </span>
          ) : null}
        </h3>
        <p className="mt-0.5 text-[13px] leading-snug text-muted">
          <Dotted parts={line} />
        </p>
      </div>
      {/* a channel's amount stands in its line, with what it means */}
      <span className="self-start text-sm font-semibold tabular-nums sm:self-center">
        {o.kind === "channel_missing" ? null : roughMoney(o.amountMinor, o.currency, locale)}
      </span>
      <div className="col-span-2 flex flex-wrap items-center gap-1.5 sm:col-span-1 sm:justify-end">
        <Press
          o={o}
          can={can}
          writing={writing}
          onWrite={() => setWriting(!writing)}
          panel={panel}
        />
        {can.change ? (
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => hide(o)}
            aria-label={t("notNowFor", {
              what: [placeName(o.place, o.room), ...line].join(", "),
            })}
            data-testid="hide-opportunity"
          >
            {t("notNow")}
          </Button>
        ) : null}
      </div>
      {writing && o.facts.kind === "extend" && o.guest?.ask ? (
        <AskPanel
          id={panel}
          o={o}
          bookingId={o.facts.bookingId}
          guest={o.guest}
          ask={o.guest.ask}
        />
      ) : null}
    </li>
  );
}

/** The one thing to do about it: a press that does it, or the page where it is done. */
function Press({
  o,
  can,
  writing,
  onWrite,
  panel,
}: {
  o: Spotted;
  can: Can;
  writing: boolean;
  onWrite: () => void;
  panel: string;
}) {
  const { t } = useWords();
  const { busy, take } = useDoing();
  const f = o.facts;
  switch (f.kind) {
    case "extend":
      return can.write && o.guest?.ask ? (
        <Button
          size="sm"
          variant={writing ? "secondary" : "primary"}
          onClick={onWrite}
          aria-expanded={writing}
          aria-controls={writing ? panel : undefined}
          data-testid="write-to-guest"
        >
          {writing ? t("ask.close") : t("ask.open", called(o.guest.first))}
        </Button>
      ) : (
        <LinkButton size="sm" href={`/reservations/${f.bookingId}`}>
          {t("ask.stay")}
        </LinkButton>
      );
    case "channel_missing":
      return can.connect ? (
        <LinkButton
          size="sm"
          href={connectAt(o.propertyId, f.channel)}
          data-testid="connect-channel"
        >
          {t("kind.channel_missing.act", { channel: channelLabel(f.channel) })}
        </LinkButton>
      ) : null;
    default:
      return can.change ? (
        <Button size="sm" disabled={busy} onClick={() => take([o])} data-testid="take-opportunity">
          {t(`kind.${f.kind}.act`, { n: pressedFor(o) })}
        </Button>
      ) : null;
  }
}

/** The question to a guest who could stay on: written for them, read and sent by a person. */
function AskPanel({
  id,
  o,
  bookingId,
  guest,
  ask: { body, language },
}: {
  id: string;
  o: Spotted;
  bookingId: string;
  guest: { first: string };
  ask: { body: string; language: string };
}) {
  const { t, locale } = useWords();
  const { busy, ask } = useDoing();
  const [text, setText] = useState(body);
  const who = called(guest.first);
  return (
    <div
      id={id}
      className="col-span-full mt-0.5 flex flex-col gap-2 rounded-2xl border border-border bg-surface-secondary p-3.5"
      data-testid="ask-panel"
    >
      <label htmlFor={`${id}-text`} className="sr-only">
        {t("ask.label", who)}
      </label>
      <Textarea
        id={`${id}-text`}
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={6}
        className="field-sizing-content min-h-36"
        dir="auto"
        lang={language}
        data-testid="ask-text"
      />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 flex-[1_1_14rem] text-[12.5px] text-muted">
          {t("ask.written", { language: languageName(language, locale) })}
        </p>
        <Button
          size="sm"
          disabled={busy || text.trim() === ""}
          onClick={() => ask(o, bookingId, text.trim())}
          data-testid="send-ask"
        >
          {t("ask.send", who)}
        </Button>
      </div>
    </div>
  );
}
