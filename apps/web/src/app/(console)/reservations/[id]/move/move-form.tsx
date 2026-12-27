"use client";

import { useActionState, useId, useState } from "react";
import { Alert, Card, Chip, Input, KeptForm, SubmitButton, cn } from "@/components/ui";
import { moveStayAction, type MoveState } from "./move.actions";

/** One place on the list, in words already. */
export interface PlaceCard {
  roomTypeId: string;
  /** "Chiado Loft", "Casa do Largo · Double room". */
  name: string;
  /** "Lisbon · Sleeps 4 · 2 free". */
  facts: string;
  best: string | null;
  sameProperty: string | null;
  tooSmall: string | null;
  /** "€420 for these nights". */
  price: string;
  /** "€40 more than Ana pays". */
  against: string | null;
  /** What the panel says about this one: "Chiado Loft closes on every channel…". */
  effect: string;
  go: string;
}

export interface MoveLabels {
  where: string;
  lead: string;
  search: string;
  nothing: string;
  effects: string;
  pick: string;
  goNone: string;
  going: string;
  keepClosed: string;
  keepClosedHint: string;
}

const SEARCH_FROM = 9;
const SHOWN = 30;

const fold = (x: string) => x.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/**
 * Where a stay goes: places on the left, what the chosen one changes on the right, one button that
 * says it all (spec 08 §8.4b). The list is a radio group, so the arrow keys walk it.
 */
export function MoveForm({
  stay,
  places,
  chosen: first,
  old,
  always,
  labels,
}: {
  stay: { bookingId: string; bookingRoomId: string; propertyId: string };
  places: PlaceCard[];
  chosen: string | null;
  /** What becomes of the place the guest leaves; `kept` when it is kept closed. */
  old: { left: string; kept: string };
  /** What happens wherever the guest goes. */
  always: string[];
  labels: MoveLabels;
}) {
  const [chosen, setChosen] = useState(first);
  const [query, setQuery] = useState("");
  const [keep, setKeep] = useState(false);
  const [state, action] = useActionState<MoveState, FormData>(moveStayAction, {});
  const hintId = useId();
  const found = places.filter((p) => fold(`${p.name} ${p.facts}`).includes(fold(query.trim())));
  const place = places.find((p) => p.roomTypeId === chosen);
  return (
    <KeptForm
      action={action}
      className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)] xl:grid-cols-[minmax(0,1fr)_minmax(0,25rem)]"
      data-testid="move-form"
    >
      <input type="hidden" name="bookingId" value={stay.bookingId} />
      <input type="hidden" name="bookingRoomId" value={stay.bookingRoomId} />
      <input type="hidden" name="propertyId" value={stay.propertyId} />
      <Card title={labels.where} description={labels.lead} className="flex flex-col gap-4">
        {places.length >= SEARCH_FROM ? (
          <Input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            // Enter in the search field looks for a place, it does not move anybody
            onKeyDown={(e) => {
              if (e.key === "Enter") e.preventDefault();
            }}
            placeholder={labels.search}
            aria-label={labels.search}
            data-testid="move-search"
          />
        ) : null}
        <fieldset className="flex flex-col gap-2.5">
          <legend className="sr-only">{labels.where}</legend>
          {found.slice(0, SHOWN).map((p) => (
            <label
              key={p.roomTypeId}
              className={cn(
                "flex cursor-pointer items-start gap-3 rounded-card border border-border px-4 py-3.5 transition-colors",
                "hover:border-border-control has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent has-[:focus-visible]:ring-offset-2",
                p.roomTypeId === chosen && "border-accent bg-selected hover:border-accent",
              )}
              data-testid="move-place"
              data-room-type-id={p.roomTypeId}
            >
              <input
                type="radio"
                name="roomTypeId"
                value={p.roomTypeId}
                checked={p.roomTypeId === chosen}
                onChange={() => setChosen(p.roomTypeId)}
                className="mt-1 size-4 shrink-0 accent-accent"
                required
              />
              <span className="flex min-w-0 flex-1 flex-wrap items-start justify-between gap-x-4 gap-y-1">
                <span className="flex min-w-0 flex-col gap-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <strong className="text-sm font-semibold">
                      <bdi>{p.name}</bdi>
                    </strong>
                    {p.best ? (
                      <Chip size="sm" color="accent">
                        {p.best}
                      </Chip>
                    ) : null}
                    {p.sameProperty ? <Chip size="sm">{p.sameProperty}</Chip> : null}
                    {p.tooSmall ? (
                      <Chip size="sm" color="warning">
                        {p.tooSmall}
                      </Chip>
                    ) : null}
                  </span>
                  <span className="text-xs text-muted">{p.facts}</span>
                </span>
                <span className="flex flex-col text-sm sm:items-end sm:text-end">
                  <span className="tabular-nums">{p.price}</span>
                  {p.against ? <span className="text-xs text-muted">{p.against}</span> : null}
                </span>
              </span>
            </label>
          ))}
          {found.length === 0 ? (
            <p className="py-4 text-sm text-muted" role="status">
              {labels.nothing.replace("{query}", query.trim())}
            </p>
          ) : null}
        </fieldset>
      </Card>

      <Card
        title={labels.effects}
        className="flex flex-col gap-4 lg:sticky lg:top-20"
        data-testid="move-effects"
      >
        {place ? (
          <ul className="flex flex-col gap-2.5 text-sm" aria-live="polite">
            {[place.effect, keep ? old.kept : old.left, ...always].map((x) => (
              <li key={x} className="flex gap-2.5">
                <span
                  aria-hidden="true"
                  className="mt-[7px] size-1.5 shrink-0 rounded-full bg-accent"
                />
                <span>{x}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">{labels.pick}</p>
        )}
        <div className="flex flex-col gap-1 border-t border-border pt-4">
          <label className="flex items-start gap-2.5 text-sm">
            <input
              type="checkbox"
              name="keepClosed"
              checked={keep}
              onChange={(e) => setKeep(e.target.checked)}
              aria-describedby={hintId}
              className="mt-0.5 size-4.5 shrink-0 rounded-md border-border accent-accent"
            />
            <span>
              {labels.keepClosed}
              <span id={hintId} className="mt-0.5 block text-xs text-muted">
                {labels.keepClosedHint}
              </span>
            </span>
          </label>
        </div>
        {state.error ? <Alert data-testid="move-error">{state.error}</Alert> : null}
        <SubmitButton
          size="lg"
          fullWidth
          disabled={!place}
          pendingLabel={labels.going}
          testId="move-go"
        >
          {place?.go ?? labels.goNone}
        </SubmitButton>
      </Card>
    </KeptForm>
  );
}
