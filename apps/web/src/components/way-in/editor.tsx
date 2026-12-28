"use client";

import { useEffect, useMemo, useState, useTransition, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { CODE_DIGITS, OPENS, SETTERS, WAYS, type Setter } from "@pms/core";
import {
  codeHoldersAction,
  placeCodeAction,
  saveWaysAction,
} from "@/app/(console)/properties/getting-in/getting-in.actions";
import { CoveredCode } from "@/components/doors/covered-code";
import { LanguageTabs } from "@/components/language-tabs";
import {
  Alert,
  Button,
  Choices,
  Dialog,
  FieldError,
  Input,
  Label,
  Segmented,
  Select,
  Textarea,
} from "@/components/ui";
import { languageName, listed } from "@/lib/format";
import type { PlaceWays, Teller, WaysChange } from "@/server/getting-in";
import type { CodeHolder } from "@pms/db";
import {
  codeInWords,
  codesTakenAway,
  draftOf,
  ROOM_WAYS,
  saidOf,
  troublesOf,
  type Draft,
} from "./draft";
import { SpreadWays } from "./spread";

const DIGITS = Array.from({ length: CODE_DIGITS.max - CODE_DIGITS.min + 1 }, (_, i) =>
  String(CODE_DIGITS.min + i),
);
/** So many names say who; more only how many. */
const NAMED = 5;

/** One place, said once: how guests get in, what they are told, and what only our people read. */
export function WayInEditor({
  place,
  places,
  teller,
  language: spoken,
  resumed,
  like,
  after,
  more,
  onClose,
  onSaved,
}: {
  place: PlaceWays;
  places: readonly PlaceWays[];
  teller: Teller | null;
  /** The language a first text starts in. */
  language: string;
  /** What was typed here before the panel was closed. */
  resumed: Draft | null;
  /** What was said of the place just before: the next one is often the same. */
  like: Draft | null;
  /** The name of that place. */
  after: string | null;
  /** There are other places nobody has said anything about. */
  more: boolean;
  onClose: (unsaved: Draft | null) => void;
  /** `next`: go on with the next place, which starts like this one. */
  onSaved: (changes: WaysChange[], next: Draft | null) => void;
}) {
  const t = useTranslations("wayIn");
  const tp = useTranslations("perPlace");
  const tl = useTranslations("perPlace.languages");
  const locale = useLocale();
  const stored = useMemo(() => draftOf(place, spoken), [place, spoken]);
  const first = useMemo(
    () =>
      like
        ? {
            ...stored,
            way: like.way,
            opens: like.opens,
            digits: like.digits,
            setter: like.setter,
            main: like.main,
            notes: { [like.main]: "" },
          }
        : stored,
    [stored, like],
  );
  const [draft, setDraft] = useState<Draft>(resumed ?? first);
  const [chosen, choose] = useState(draft.main);
  /** Pressing save with something missing: from then on what is missing is said, too. */
  const [tried, setTried] = useState(false);
  const [failed, setFailed] = useState(false);
  const [spreading, setSpreading] = useState(false);
  const [forgetting, setForgetting] = useState(false);
  const [holders, setHolders] = useState<CodeHolder[] | null>(null);
  const [pending, start] = useTransition();

  const set = (part: Partial<Draft>): void => {
    setFailed(false);
    setDraft((d) => ({ ...d, ...part }));
  };
  const setRoom = (unitId: string, part: Partial<Draft["room"][string]>): void =>
    set({ room: { ...draft.room, [unitId]: { ...draft.room[unitId]!, ...part } } });

  const { id: propertyId } = place;
  const troubles = troublesOf(draft, place);
  const typed = JSON.stringify(draft) !== JSON.stringify(resumed ? stored : first);
  const changed =
    JSON.stringify(saidOf(draft, place)) !== JSON.stringify(saidOf(stored, place)) &&
    draft.way !== null;

  // who has been told a code that stops working is asked for once, when the first one does
  const taken = codesTakenAway(draft, place);
  const asks = taken.size > 0;
  useEffect(() => {
    if (!asks) return;
    let gone = false;
    codeHoldersAction({ propertyId })
      .then((who) => {
        if (!gone) setHolders(who);
      })
      .catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [asks, propertyId]);

  const written = [
    ...new Set([
      ...Object.keys(draft.notes),
      ...Object.values(draft.room).flatMap((r) => Object.keys(r.notes)),
    ]),
  ];
  const language = written.includes(chosen) ? chosen : draft.main;
  const leaveOut = (l: string): void => {
    const without = (notes: Record<string, string>): Record<string, string> =>
      Object.fromEntries(Object.entries(notes).filter(([x]) => x !== l));
    const notes = without(draft.notes);
    const main = l === draft.main ? (written.find((x) => x !== l) ?? spoken) : draft.main;
    set({
      notes: { [main]: "", ...notes },
      main,
      room: Object.fromEntries(
        Object.entries(draft.room).map(([id, r]) => [id, { ...r, notes: without(r.notes) }]),
      ),
    });
    choose(main);
  };

  const send = (changes: WaysChange[], next: Draft | null): void =>
    start(async () => {
      setFailed(false);
      try {
        await saveWaysAction(changes);
      } catch {
        setFailed(true);
        return;
      }
      onSaved(changes, next);
    });
  /** True when all of it can be kept; else the first field that cannot gets the focus. */
  const complete = (): boolean => {
    const [key] = troubles.keys();
    if (key === undefined) return true;
    setTried(true);
    document.getElementById(`way-${key}`)?.focus();
    return false;
  };
  /** A sign that does not belong is said at once, what is missing only on save. */
  const trouble = (key: string, value: string | null): string | null => {
    const why = troubles.get(key);
    if (!why || why === "missing") return null;
    return tried || (value ?? "").trim().length > 1 ? t(`problem.${why}`) : null;
  };

  const said = (which: (unitId: string | null) => boolean): ReactNode => {
    const names = [
      ...new Map(
        (holders ?? [])
          .filter((h) => taken.has(h.unitId) && which(h.unitId))
          .map((h) => [h.bookingId, h.name]),
      ).values(),
    ].filter((n) => n !== null);
    if (names.length === 0) return null;
    const shown = names.slice(0, NAMED);
    if (names.length > NAMED) shown.push(t("andMore", { n: names.length - NAMED }));
    return (
      <Alert tone="info" live={false} data-testid="code-holders">
        {t("holders", { names: listed(shown, locale) })}{" "}
        {teller?.enabled && teller.again
          ? t("holdersTold", { name: teller.name })
          : t("holdersAlone")}
      </Alert>
    );
  };

  const others = places.filter((p) => p.id !== propertyId);
  const mayCopy = draft.way !== null && draft.way !== "fixed" && others.length > 0;
  const setters = (value: Setter, onChange: (s: Setter) => void): ReactNode => (
    <Choices
      className="mt-2"
      label={t("setter")}
      value={value}
      onChange={onChange}
      options={SETTERS.map((s) => ({
        value: s,
        label: t(`setters.${s}`),
        hint: t(`setterHint.${s}`),
      }))}
      testId="setter"
    />
  );
  const digits = (id: string, value: number, onChange: (n: number) => void): ReactNode => (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{t("digits")}</Label>
      <Select
        id={id}
        value={String(value)}
        onChange={(v) => onChange(Number(v))}
        options={DIGITS.map((n) => ({ value: n, label: n }))}
        className="w-24"
        testId="digits"
      />
      <p className="text-xs text-muted">{t("digitsHint")}</p>
    </div>
  );
  const noteError = tried && troubles.has("notes") ? t("notesNeeded") : null;

  return (
    <>
      <Dialog
        open={!spreading}
        onClose={() => {
          if (!spreading) onClose(typed ? draft : null);
        }}
        title={<bdi>{place.title}</bdi>}
        {...(after ? { description: t("savedNext", { place: after }) } : {})}
        placement="side"
        className="w-[min(40rem,100vw)]"
        testId="way-editor"
        footer={
          <>
            {mayCopy ? (
              <Button
                variant="secondary"
                className="me-auto"
                disabled={pending}
                onClick={() => {
                  if (complete()) setSpreading(true);
                }}
                data-testid="spread-open"
              >
                {tp("spread.open")}
              </Button>
            ) : null}
            <Button
              variant="ghost"
              className="max-sm:hidden"
              onClick={() => onClose(null)}
              disabled={pending}
            >
              {tp("cancel")}
            </Button>
            {more && place.own === null ? (
              <Button
                variant="secondary"
                disabled={pending || !changed}
                onClick={() => {
                  if (complete()) send([saidOf(draft, place)], draft);
                }}
                data-testid="save-next"
              >
                {t("saveNext")}
              </Button>
            ) : null}
            <Button
              disabled={pending || !changed}
              onClick={() => {
                if (complete()) send([saidOf(draft, place)], null);
              }}
              data-testid="save-way"
            >
              {pending ? tp("saving") : tp("save")}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-7">
          {failed ? <Alert tone="error">{tp("failed")}</Alert> : null}
          {tried && troubles.size > 0 ? <Alert tone="error">{t("missing")}</Alert> : null}
          <Choices
            label={t("how")}
            value={draft.way}
            onChange={(way) => set({ way })}
            options={WAYS.map((w) => ({
              value: w,
              label: t(`ways.${w}`),
              hint: t(`wayHint.${w}`),
            }))}
            testId="ways"
          />
          {draft.way === null ? null : (
            <>
              {draft.way === "met" ? (
                said((unitId) => unitId === null)
              ) : (
                <Part title={t("opens")}>
                  <Segmented
                    label={t("opens")}
                    value={draft.opens}
                    onChange={(opens) => set({ opens })}
                    options={OPENS.map((o) => ({ value: o, label: t(`opensWhat.${o}`) }))}
                    className="self-start"
                    testId="opens"
                  />
                  {draft.way === "fixed" ? (
                    <CodeField
                      id="way-code"
                      label={place.own?.codeMasked ? t("newCode") : t("code")}
                      value={draft.code}
                      masked={place.own?.codeMasked ?? null}
                      read={() => placeCodeAction({ propertyId, wayId: place.own!.id })}
                      what={place.title}
                      error={trouble("code", draft.code)}
                      onChange={(code) => set({ code })}
                    />
                  ) : null}
                  {said((unitId) => unitId === null)}
                  {draft.way === "per_guest" ? (
                    <>
                      {digits("way-digits", draft.digits, (n) => set({ digits: n }))}
                      {place.rooms.length > 0 ? (
                        <p className="text-sm text-muted">{t("setterShared")}</p>
                      ) : (
                        setters(draft.setter, (setter) => set({ setter }))
                      )}
                    </>
                  ) : null}
                </Part>
              )}

              <Part
                title={t("notes")}
                hint={t(`notesHint.${draft.way === "met" ? "met" : "code"}`)}
              >
                <LanguageTabs
                  written={written}
                  main={draft.main}
                  open={language}
                  onOpen={choose}
                  onAdd={(l) => {
                    set({ notes: { ...draft.notes, [l]: "" } });
                    choose(l);
                  }}
                />
                <Textarea
                  key={language}
                  id="way-notes"
                  value={draft.notes[language] ?? ""}
                  onChange={(e) => set({ notes: { ...draft.notes, [language]: e.target.value } })}
                  aria-label={t("notesIn", { language: languageName(language, locale) })}
                  aria-invalid={noteError ? true : undefined}
                  aria-describedby={noteError ? "way-notes-error" : undefined}
                  dir={draft.notes[language] ? "auto" : undefined}
                  placeholder={t(`notesExample.${draft.way === "met" ? "met" : draft.opens}`)}
                  maxLength={2000}
                  rows={4}
                  className="field-sizing-content min-h-28"
                  data-testid="way-notes"
                />
                {noteError ? <FieldError id="way-notes-error">{noteError}</FieldError> : null}
                {codeInWords(draft) ? (
                  <Alert tone="warning" data-testid="code-in-words">
                    {t("notesCode")}
                  </Alert>
                ) : null}
                {written.length > 1 ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="self-start"
                    onClick={() => leaveOut(language)}
                  >
                    {tl("remove", { language: languageName(language, locale) })}
                  </Button>
                ) : null}
              </Part>

              {place.rooms.length > 0 ? (
                <section className="flex flex-col gap-3">
                  <Choices
                    label={t("rooms")}
                    value={draft.rooms}
                    onChange={(rooms) => set({ rooms })}
                    options={ROOM_WAYS.map((r) => ({
                      value: r,
                      label: t(`roomsWay.${r}`),
                      ...(r === "none" ? {} : { hint: t(`roomsWayHint.${r}`) }),
                    }))}
                    testId="rooms-way"
                  />
                  {said((unitId) => unitId !== null)}
                  {draft.rooms === "per_guest" ? (
                    <>
                      {digits("way-room-digits", draft.roomDigits, (n) => set({ roomDigits: n }))}
                      {setters(draft.roomSetter, (roomSetter) => set({ roomSetter }))}
                    </>
                  ) : null}
                  {draft.rooms === "none" ? null : (
                    <div className="mt-1">
                      <h3 className="text-sm font-bold">{t(`roomsList.${draft.rooms}`)}</h3>
                      {draft.rooms === "fixed" ? (
                        <p className="mt-0.5 text-xs text-muted">{t("roomsEmpty")}</p>
                      ) : null}
                      <ul className="divide-y divide-border" data-testid="room-ways">
                        {place.rooms.map((r) => {
                          const mine = draft.room[r.unitId]!;
                          return (
                            <li key={r.unitId} className="grid gap-2 py-3" data-room={r.unitId}>
                              <span className="text-sm font-semibold">
                                <bdi>{r.name}</bdi>
                              </span>
                              {draft.rooms === "fixed" ? (
                                <CodeField
                                  id={`way-room:${r.unitId}`}
                                  label={t("roomCode", { room: r.name })}
                                  hidden
                                  value={mine.code}
                                  masked={r.way?.codeMasked ?? null}
                                  read={() => placeCodeAction({ propertyId, wayId: r.way!.id })}
                                  what={`${place.title}, ${r.name}`}
                                  error={trouble(`room:${r.unitId}`, mine.code)}
                                  onChange={(code) => setRoom(r.unitId, { code })}
                                  {...(r.way?.codeMasked && mine.code?.trim() === ""
                                    ? { hint: t("roomNone") }
                                    : {})}
                                />
                              ) : null}
                              <Input
                                value={mine.notes[language] ?? ""}
                                onChange={(e) =>
                                  setRoom(r.unitId, {
                                    notes: { ...mine.notes, [language]: e.target.value },
                                  })
                                }
                                aria-label={`${t("roomWhere", { room: r.name })}, ${languageName(language, locale)}`}
                                placeholder={t("roomWhereExample")}
                                dir={mine.notes[language] ? "auto" : undefined}
                                maxLength={300}
                              />
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )}
                </section>
              ) : null}

              <Part title={t("staff")} hint={t("staffHint")}>
                <Textarea
                  value={draft.staff}
                  onChange={(e) => set({ staff: e.target.value })}
                  aria-label={t("staff")}
                  dir={draft.staff ? "auto" : undefined}
                  maxLength={1000}
                  rows={2}
                  className="field-sizing-content min-h-18"
                  data-testid="staff-note"
                />
              </Part>
            </>
          )}
          {place.own ? (
            forgetting ? (
              <Alert tone="warning" title={t("forgetSure", { place: place.title })}>
                <div className="flex flex-col gap-2.5">
                  <span>{t("forgetHint")}</span>
                  <span className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="danger"
                      disabled={pending}
                      onClick={() => send([{ propertyId, own: null, rooms: [] }], null)}
                      data-testid="forget-way-do"
                    >
                      {t("forget")}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setForgetting(false)}>
                      {tp("cancel")}
                    </Button>
                  </span>
                </div>
              </Alert>
            ) : (
              <Button
                size="sm"
                variant="ghost"
                className="self-start text-danger"
                onClick={() => setForgetting(true)}
                data-testid="forget-way"
              >
                {t("forget")}
              </Button>
            )
          ) : null}
        </div>
      </Dialog>
      {spreading ? (
        <SpreadWays
          open
          onClose={() => setSpreading(false)}
          place={place}
          others={others}
          said={saidOf(draft, place)}
          withThis={changed}
          busy={pending}
          failed={failed}
          onSave={(changes) => send([...(changed ? [saidOf(draft, place)] : []), ...changes], null)}
        />
      ) : null}
    </>
  );
}

function Part({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <div>
        <h3 className="text-sm font-bold">{title}</h3>
        {hint ? <p className="mt-0.5 text-xs leading-relaxed text-muted">{hint}</p> : null}
      </div>
      {children}
    </section>
  );
}

/** A code that stays covered until somebody types another one. */
function CodeField({
  id,
  label,
  hidden = false,
  value,
  masked,
  read,
  what,
  error,
  hint,
  onChange,
}: {
  id: string;
  label: string;
  /** The label is only read out: what it is about stands beside it. */
  hidden?: boolean;
  /** What was typed; null while the code there is stays. */
  value: string | null;
  masked: string | null;
  read: () => Promise<string>;
  what: string;
  error: string | null;
  hint?: string;
  onChange: (code: string | null) => void;
}) {
  const t = useTranslations("wayIn");
  const [mine, setMine] = useState(false);
  if (value === null && masked !== null)
    return (
      <span className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <CoveredCode masked={masked} read={read} what={what} />
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            setMine(true);
            onChange("");
          }}
          aria-label={`${t("changeCode")}: ${what}`}
          data-testid="change-code"
        >
          {t("changeCode")}
        </Button>
      </span>
    );
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id} className={hidden ? "sr-only" : ""}>
        {label}
      </Label>
      <span className="flex flex-wrap items-center gap-2">
        <Input
          id={id}
          value={value ?? ""}
          onChange={(e) => onChange(e.target.value)}
          placeholder={t("codeExample")}
          autoComplete="off"
          // eslint-disable-next-line jsx-a11y/no-autofocus -- the person has just asked for this field
          autoFocus={mine}
          dir={value ? "ltr" : undefined}
          maxLength={40}
          className="w-56 max-w-full tabular-nums"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          data-testid="code"
        />
        {masked !== null ? (
          <Button size="sm" variant="ghost" onClick={() => onChange(null)}>
            {t("keepCode")}
          </Button>
        ) : null}
      </span>
      {error ? (
        <FieldError id={`${id}-error`}>{error}</FieldError>
      ) : hint ? (
        <p className="text-xs text-muted">{hint}</p>
      ) : null}
    </div>
  );
}
