"use client";

import { useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { codeProblem, isRoomNumber, OPENS, type Opens, type WayInState } from "@pms/core";
import {
  anotherCodeAction,
  guestCodeAction,
} from "@/app/(console)/properties/getting-in/getting-in.actions";
import Link from "@/components/link";
import {
  Alert,
  Button,
  Checkbox,
  Chip,
  Dialog,
  FieldError,
  Input,
  Label,
  Segmented,
} from "@/components/ui";
import { useChange, type Change } from "@/components/use-change";
import { moment } from "@/lib/format";
import type { ShownCode } from "@pms/db";
import { CoveredCode } from "./covered-code";
import { SetCodeDialog } from "./set-dialog";

/** A stay as its doors see it. */
export interface StayAtDoor {
  bookingId: string;
  propertyId: string;
  propertyTitle: string;
  timezone: string;
  guest: string;
}

/**
 * How one guest gets in (spec 08 §8.2 and §8.4a): the code of every door they pass, whether the
 * door knows it and whether they do, and another one for them alone when theirs does not work.
 */
export function StayDoors({
  stay,
  state,
  codes,
  closed,
  may,
}: {
  stay: StayAtDoor;
  state: WayInState;
  codes: readonly ShownCode[];
  /** Cancelled, nobody came, or they have left: there is no door to open for anybody. */
  closed: boolean;
  may: { read: boolean; change: boolean };
}) {
  const t = useTranslations("doors");
  const { toast, busy, change } = useChange();
  const [open, setOpen] = useState(false);
  const [setting, setSetting] = useState<ShownCode | null>(null);
  const read = (c: ShownCode) =>
    may.read ? () => guestCodeAction({ propertyId: stay.propertyId, codeId: c.id }) : null;
  // "102" above a code would look like one
  const door = (c: ShownCode): string =>
    c.room === null
      ? t(c.opens === "key_box" ? "keyBox" : "front")
      : isRoomNumber(c.room)
        ? t("room", { room: c.room })
        : c.room;
  const whose = (c: ShownCode): string => `${stay.guest}, ${door(c)}`;
  return (
    <div
      className="flex min-w-0 flex-col gap-1 rounded-card border border-border p-4"
      data-testid="stay-doors"
      data-state={closed ? "over" : state}
    >
      {toast}
      <span className="text-xs font-semibold text-muted">{t("stay.label")}</span>
      {closed ? (
        <>
          <strong className="font-display text-2xl font-bold text-muted">—</strong>
          <span className="text-xs text-muted">{t("stay.closed")}</span>
        </>
      ) : (
        <>
          {codes.length === 0 ? (
            <strong className="line-clamp-2 font-display text-lg leading-tight font-bold tracking-tight">
              {t(`state.${state}`)}
            </strong>
          ) : codes.length === 1 ? (
            <CoveredCode
              key={codes[0]!.id}
              masked={codes[0]!.masked}
              read={read(codes[0]!)}
              what={whose(codes[0]!)}
              big
            />
          ) : (
            <ul className="flex flex-col gap-0.5">
              {codes.map((c) => (
                <li key={c.id} className="flex flex-wrap items-baseline gap-x-2">
                  <bdi className="text-xs text-muted">{door(c)}</bdi>
                  <CoveredCode masked={c.masked} read={read(c)} what={whose(c)} />
                </li>
              ))}
            </ul>
          )}
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
            {codes.length > 0 ? (
              <span
                className={
                  state === "not_set" || state === "no_room" ? "text-warning-soft-foreground" : ""
                }
              >
                {t(`state.${state}`)}
              </span>
            ) : null}
            <button
              type="button"
              className="font-semibold text-accent hover:underline pointer-coarse:min-h-11"
              onClick={() => setOpen(true)}
              aria-label={t("stay.openOf", { guest: stay.guest })}
              data-testid="stay-doors-open"
            >
              {t("stay.open")}
            </button>
          </span>
        </>
      )}
      {open ? (
        <Dialog
          open
          onClose={() => setOpen(false)}
          title={t("stay.title", { guest: stay.guest })}
          description={t(`stay.say.${state}`, { place: stay.propertyTitle })}
          className="w-[min(34rem,calc(100vw-2rem))]"
          testId="stay-doors-dialog"
          footer={
            <Button variant="secondary" onClick={() => setOpen(false)}>
              {t("stay.close")}
            </Button>
          }
        >
          {codes.length > 0 ? (
            <ul className="flex flex-col divide-y divide-border">
              {codes.map((c) => (
                <DoorRow
                  key={c.id}
                  stay={stay}
                  code={c}
                  door={door(c)}
                  read={read(c)}
                  mayChange={may.change}
                  busy={busy}
                  change={change}
                  onSet={() => {
                    setOpen(false);
                    setSetting(c);
                  }}
                />
              ))}
            </ul>
          ) : may.change && state !== "no_room" ? (
            <GiveCode stay={stay} busy={busy} change={change} />
          ) : null}
          <p className="text-sm">
            <Link
              href={`/properties/getting-in?propertyId=${stay.propertyId}`}
              className="font-semibold text-accent hover:underline"
            >
              {t("stay.place", { place: stay.propertyTitle })}
            </Link>
          </p>
        </Dialog>
      ) : null}
      {setting ? (
        <SetCodeDialog
          code={{ ...setting, ...stay }}
          onClose={() => setSetting(null)}
          change={change}
        />
      ) : null}
    </div>
  );
}

/** One door: its code, since when it knows it, and what can be done about it. */
function DoorRow({
  stay,
  code: c,
  door,
  read,
  mayChange,
  busy,
  change,
  onSet,
}: {
  stay: StayAtDoor;
  code: ShownCode;
  door: string;
  read: (() => Promise<string>) | null;
  mayChange: boolean;
  busy: boolean;
  change: Change;
  onSet: () => void;
}) {
  const t = useTranslations("doors");
  const locale = useLocale();
  const [asking, ask] = useState<"typed" | "usual" | null>(null);
  const at = { propertyId: stay.propertyId, bookingId: stay.bookingId, unitId: c.unitId };
  const saved = t("stay.saved", { guest: stay.guest });
  const time = (iso: string): string => moment(iso, locale, stay.timezone);
  return (
    <li className="flex flex-col gap-2 py-4 first:pt-0" data-testid="stay-door" data-due={c.due}>
      <span className="flex flex-wrap items-center gap-2 text-sm">
        <bdi className="font-semibold">{door}</bdi>
        {c.due === null ? null : (
          <Chip size="sm" color="warning">
            {t(c.due === "hours" ? "newHours" : "stay.notYet", { opens: c.opens })}
          </Chip>
        )}
        {c.madeBy === "guest" ? null : (
          <Chip size="sm">{t(c.madeBy === "fixed" ? "stay.everybody" : "stay.hand")}</Chip>
        )}
      </span>
      <CoveredCode masked={c.masked} read={read} what={`${stay.guest}, ${door}`} big />
      <span className="text-xs text-muted">
        {t("stay.works", { from: time(c.validFrom), until: time(c.validTo) })}
        {c.madeBy !== "fixed" && c.setAt && c.due === null
          ? ` · ${t("stay.since", { opens: c.opens, when: time(c.setAt) })}`
          : ""}
      </span>
      {!mayChange ? null : asking === "typed" ? (
        <TypedCode
          id={`code-${c.id}`}
          opens={c.unitId === null ? c.opens : null}
          busy={busy}
          onCancel={() => ask(null)}
          onSave={(own) => {
            ask(null);
            change(() => anotherCodeAction({ ...at, own }), saved);
          }}
        />
      ) : asking === "usual" ? (
        <Alert tone="warning" live={false}>
          <div className="flex flex-col gap-2.5">
            <span>{t(c.madeBy === "hand" ? "stay.usualSure" : "stay.makeSure")}</span>
            <span className="flex flex-wrap gap-2">
              <Button
                size="sm"
                disabled={busy}
                onClick={() => {
                  ask(null);
                  change(() => anotherCodeAction({ ...at, own: null }), saved);
                }}
                data-testid="usual-code-do"
              >
                {t(c.madeBy === "hand" ? "stay.usual" : "stay.make")}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => ask(null)}>
                {t("stay.back")}
              </Button>
            </span>
          </div>
        </Alert>
      ) : (
        <span className="flex flex-wrap gap-2">
          {c.due ? (
            <Button size="sm" onClick={onSet} data-testid="set-code-open">
              {t("set", { opens: c.opens })}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={() => ask("typed")}
            aria-label={t("stay.anotherOf", { what: door })}
            data-testid="another-code"
          >
            {t("stay.another")}
          </Button>
          {c.madeBy === "fixed" ? null : (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => ask("usual")}
              data-testid="usual-code"
            >
              {t(c.madeBy === "hand" ? "stay.usual" : "stay.make")}
            </Button>
          )}
        </span>
      )}
    </li>
  );
}

/** A guest who gets a code although nobody else here does: for a late arrival, say. */
function GiveCode({ stay, busy, change }: { stay: StayAtDoor; busy: boolean; change: Change }) {
  const t = useTranslations("doors");
  const [typing, setTyping] = useState(false);
  if (!typing)
    return (
      <Button
        size="sm"
        variant="secondary"
        className="self-start"
        onClick={() => setTyping(true)}
        data-testid="give-code"
      >
        {t("stay.give")}
      </Button>
    );
  return (
    <TypedCode
      id="code-own"
      opens="door"
      busy={busy}
      onCancel={() => setTyping(false)}
      onSave={(own) => {
        setTyping(false);
        change(
          () =>
            anotherCodeAction({
              propertyId: stay.propertyId,
              bookingId: stay.bookingId,
              unitId: null,
              own,
            }),
          t("stay.saved", { guest: stay.guest }),
        );
      }}
    />
  );
}

/** A code typed for one guest: what it opens, and whether the door knows it already. */
function TypedCode({
  id,
  opens: first,
  busy,
  onCancel,
  onSave,
}: {
  id: string;
  /** Null for a room, which has nothing but its door. */
  opens: Opens | null;
  busy: boolean;
  onCancel: () => void;
  onSave: (own: { code: string; opens: Opens; set: boolean }) => void;
}): ReactNode {
  const t = useTranslations("doors");
  const [code, setCode] = useState("");
  const [opens, setOpens] = useState<Opens>(first ?? "door");
  const [set, setSet] = useState(false);
  const [tried, setTried] = useState(false);
  const why = codeProblem(code);
  const error = why && (tried || code.trim().length > 1) ? t(`problem.${why}`) : null;
  return (
    <form
      className="flex flex-col gap-3 rounded-xl border border-border bg-surface-secondary p-3.5"
      onSubmit={(e) => {
        e.preventDefault();
        if (why) setTried(true);
        else onSave({ code: code.trim(), opens, set });
      }}
      data-testid="typed-code"
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={id}>{t("stay.only")}</Label>
        <Input
          id={id}
          value={code}
          onChange={(e) => setCode(e.target.value)}
          autoComplete="off"
          // eslint-disable-next-line jsx-a11y/no-autofocus -- the person has just asked for this field
          autoFocus
          dir={code ? "ltr" : undefined}
          maxLength={40}
          className="w-56 max-w-full tabular-nums"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
        />
        {error ? <FieldError id={`${id}-error`}>{error}</FieldError> : null}
      </div>
      {first === null ? null : (
        <Segmented
          label={t("at")}
          value={opens}
          onChange={setOpens}
          options={OPENS.map((o) => ({ value: o, label: t(o === "key_box" ? "keyBox" : "front") }))}
          size="sm"
          className="self-start"
        />
      )}
      <Checkbox checked={set} onChange={setSet} description={t("stay.alreadyHint")}>
        {t("stay.already")}
      </Checkbox>
      <span className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={busy} data-testid="typed-code-save">
          {t("stay.another")}
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          {t("stay.back")}
        </Button>
      </span>
    </form>
  );
}
