"use client";

import { useActionState, useRef, useState, useTransition } from "react";
import {
  Alert,
  Card,
  Chip,
  ConfirmSubmit,
  Input,
  KeptForm,
  LinkButton,
  Select,
  SubmitButton,
  cn,
} from "@/components/ui";
import { combineAction, previewCombineAction, type CombineState } from "./combined.actions";
import type { CombineWords } from "./words";

/** One listing or room type, in words already. */
export interface PlaceOption {
  id: string;
  propertyId: string;
  name: string;
  facts: string;
  count: number;
  address: string | null;
  /** The label of its number field: "How many of Double room it takes". */
  unitsLabel: string;
  ofCount: string;
  /** It is made of others itself. */
  isWhole: boolean;
}

export type CombineLabels = Record<
  | "whole"
  | "wholeHint"
  | "choose"
  | "parts"
  | "partsHint"
  | "search"
  | "nothing"
  | "sameAddress"
  | "sameProperty"
  | "isWhole"
  | "effects"
  | "pick"
  | "counting"
  | "save"
  | "saving"
  | "cancel"
  | "apart"
  | "apartTitle"
  | "apartBody"
  | "apartGo",
  string
>;

const SEARCH_FROM = 9;
const SHOWN = 40;
const fold = (x: string) => x.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/**
 * Which listings are the same rooms (spec 06 §6.2a): the whole on top, its parts below, and on the
 * side what the calendars will do about it, counted anew with every tick.
 */
export function CombineForm({
  places,
  first,
  linked,
  labels,
}: {
  places: PlaceOption[];
  first: { wholeId: string; units: Record<string, number>; words: CombineWords | null };
  /** It is combined now: the whole stays what it is, and it can be taken apart. */
  linked: boolean;
  labels: CombineLabels;
}) {
  const [wholeId, setWholeId] = useState(first.wholeId);
  const [units, setUnits] = useState(first.units);
  const [query, setQuery] = useState("");
  const [words, setWords] = useState(first.words);
  const [counting, count] = useTransition();
  const [state, action] = useActionState<CombineState, FormData>(combineAction, {});
  const asked = useRef(0);
  const whole = places.find((p) => p.id === wholeId);

  /** Asks again after every change; only the last answer counts. */
  const look = (id: string, next: Record<string, number>) => {
    const mine = ++asked.current;
    const place = places.find((p) => p.id === id);
    const parts = Object.entries(next).map(([partId, n]) => ({ partId, units: n }));
    if (!place || parts.length === 0) {
      setWords(null);
      return;
    }
    count(async () => {
      const said = await previewCombineAction({
        propertyId: place.propertyId,
        wholeId: id,
        parts,
      });
      if (mine === asked.current) setWords(said);
    });
  };
  const choose = (id: string) => {
    const next = Object.fromEntries(Object.entries(units).filter(([part]) => part !== id));
    setWholeId(id);
    setUnits(next);
    look(id, next);
  };
  const set = (id: string, n: number | null) => {
    const others = Object.fromEntries(Object.entries(units).filter(([part]) => part !== id));
    const next = n === null ? others : { ...others, [id]: n };
    setUnits(next);
    look(wholeId, next);
  };

  /** The neighbours first: what is at the same address is likely what somebody looks for. */
  const near = (p: PlaceOption) =>
    p.propertyId === whole?.propertyId ? 1 : p.address && p.address === whole?.address ? 2 : 3;
  const place = (p: PlaceOption) => (p.id in first.units ? 0 : near(p));
  const candidates = places.filter((p) => p.id !== wholeId).sort((a, b) => place(a) - place(b));
  const found = candidates.filter((p) => fold(`${p.name} ${p.facts}`).includes(fold(query.trim())));
  const shown = [
    ...found.slice(0, SHOWN),
    // a tick never disappears behind a search or the end of the list
    ...candidates.filter((p) => units[p.id] !== undefined && !found.slice(0, SHOWN).includes(p)),
  ];
  const ticked = Object.keys(units).length;
  return (
    <KeptForm
      action={action}
      className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)] xl:grid-cols-[minmax(0,1fr)_minmax(0,25rem)]"
      data-testid="combine-form"
    >
      <input type="hidden" name="wholeId" value={wholeId} />
      <input type="hidden" name="propertyId" value={whole?.propertyId ?? ""} />
      <Card className="flex flex-col gap-6">
        <Select
          label={labels.whole}
          description={labels.wholeHint}
          value={wholeId}
          onChange={choose}
          disabled={linked}
          testId="combine-whole"
        >
          <option value="" disabled>
            {labels.choose}
          </option>
          {places.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} · {p.facts}
            </option>
          ))}
        </Select>
        {whole ? (
          <fieldset className="flex flex-col gap-2.5">
            <legend className="text-sm font-semibold">{labels.parts}</legend>
            <p className="mt-1 text-xs text-muted">{labels.partsHint}</p>
            {candidates.length >= SEARCH_FROM ? (
              <Input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.preventDefault();
                }}
                placeholder={labels.search}
                aria-label={labels.search}
              />
            ) : null}
            {shown.map((p) => {
              const n = units[p.id];
              const on = n !== undefined;
              const wrong = on && words?.at === p.id;
              return (
                <div
                  key={p.id}
                  className={cn(
                    "flex flex-wrap items-center gap-x-4 gap-y-2 rounded-card border px-4 py-3 transition-colors",
                    wrong
                      ? "border-danger"
                      : on
                        ? "border-accent bg-selected"
                        : "border-border hover:border-border-control",
                  )}
                  data-testid="combine-part"
                  data-room-type-id={p.id}
                >
                  <label className="flex min-w-0 flex-1 basis-56 cursor-pointer items-start gap-3">
                    <input
                      type="checkbox"
                      name="part"
                      value={p.id}
                      checked={on}
                      onChange={(e) => set(p.id, e.target.checked ? 1 : null)}
                      className="mt-0.5 size-4.5 shrink-0 accent-accent"
                    />
                    <span className="flex min-w-0 flex-col gap-1">
                      <span className="flex flex-wrap items-center gap-2">
                        <strong className="text-sm font-semibold">
                          <bdi>{p.name}</bdi>
                        </strong>
                        {near(p) < 3 ? (
                          <Chip size="sm" color="accent">
                            {near(p) === 1 ? labels.sameProperty : labels.sameAddress}
                          </Chip>
                        ) : null}
                        {p.isWhole ? <Chip size="sm">{labels.isWhole}</Chip> : null}
                      </span>
                      <span className="text-xs text-muted">{p.facts}</span>
                    </span>
                  </label>
                  {on && p.count > 1 ? (
                    <span className="flex items-center gap-2 text-sm">
                      <Input
                        type="number"
                        name={`units.${p.id}`}
                        min={1}
                        max={p.count}
                        value={n}
                        onChange={(e) => {
                          const typed = Math.trunc(Number(e.target.value));
                          if (typed >= 1 && typed <= p.count) set(p.id, typed);
                        }}
                        aria-label={p.unitsLabel}
                        className="w-18 tabular-nums"
                      />
                      <span className="text-muted">{p.ofCount}</span>
                    </span>
                  ) : null}
                </div>
              );
            })}
            {shown.length === 0 ? (
              <p className="py-3 text-sm text-muted" role="status">
                {labels.nothing.replace("{query}", query.trim())}
              </p>
            ) : null}
          </fieldset>
        ) : null}
      </Card>

      <Card
        title={labels.effects}
        className="flex flex-col gap-4 lg:sticky lg:top-20"
        data-testid="combine-effects"
        aria-busy={counting}
      >
        <div className="flex flex-col gap-3" aria-live="polite">
          {!whole || ticked === 0 ? (
            <p className="text-sm text-muted">{labels.pick}</p>
          ) : words === null ? (
            <p className="text-sm text-muted">{labels.counting}</p>
          ) : words.problem ? (
            <Alert live={false} data-testid="combine-problem">
              {words.problem}
            </Alert>
          ) : (
            <>
              <ul
                className={cn(
                  "flex flex-col gap-2.5 text-sm transition-opacity",
                  counting && "opacity-60",
                )}
              >
                {words.lines.map((x) => (
                  <li key={x} className="flex gap-2.5">
                    <span
                      aria-hidden="true"
                      className="mt-[7px] size-1.5 shrink-0 rounded-full bg-accent"
                    />
                    <span>{x}</span>
                  </li>
                ))}
              </ul>
              {words.clashes ? (
                <Alert live={false} title={words.clashes.title} data-testid="combine-clash">
                  <ul className="mt-1 flex flex-col gap-0.5">
                    {words.clashes.rows.map((x) => (
                      <li key={x}>{x}</li>
                    ))}
                    {words.clashes.more ? <li>{words.clashes.more}</li> : null}
                  </ul>
                  <p className="mt-2 font-semibold">{words.clashes.next}</p>
                </Alert>
              ) : null}
            </>
          )}
        </div>
        {state.error ? <Alert data-testid="combine-error">{state.error}</Alert> : null}
        <div className="flex flex-col gap-2 border-t border-border pt-4">
          <SubmitButton
            size="lg"
            fullWidth
            disabled={!whole || ticked === 0 || Boolean(words?.problem)}
            pendingLabel={labels.saving}
            testId="combine-go"
          >
            {labels.save}
          </SubmitButton>
          <LinkButton href="/properties/combined" variant="ghost" fullWidth>
            {labels.cancel}
          </LinkButton>
        </div>
      </Card>
    </KeptForm>
  );
}

/** "Sell them separately again", asked once. */
export function TakeApart({
  wholeId,
  propertyId,
  labels,
}: {
  wholeId: string;
  propertyId: string;
  labels: CombineLabels;
}) {
  const [state, action] = useActionState<CombineState, FormData>(combineAction, {});
  return (
    <form action={action} className="flex flex-col items-start gap-1.5">
      <input type="hidden" name="wholeId" value={wholeId} />
      <input type="hidden" name="propertyId" value={propertyId} />
      <input type="hidden" name="apart" value="yes" />
      <ConfirmSubmit
        title={labels.apartTitle}
        body={labels.apartBody}
        confirmLabel={labels.apartGo}
        cancelLabel={labels.cancel}
        pendingLabel={labels.saving}
        testId="combine-apart"
      >
        {labels.apart}
      </ConfirmSubmit>
      {state.error ? <Alert>{state.error}</Alert> : null}
    </form>
  );
}
