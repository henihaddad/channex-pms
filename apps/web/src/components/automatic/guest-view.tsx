"use client";

import type { ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { localToInstant } from "@pms/core";
import type { JourneyGuest } from "@pms/db";
import { Dotted } from "@/components/dotted";
import Link from "@/components/link";
import { cn, Select } from "@/components/ui";
import { channelLabel, clock, day, languageName, shortStay } from "@/lib/format";
import { gaps } from "@/lib/text-fields";
import type { GuestLook, LookedMessage, Whose } from "@/server/automatic";
import { fateOf, fieldWords, fillHref, lackWords, type Fate } from "./words";

const DOT: Record<Fate["tone"], string> = {
  sent: "bg-success",
  soon: "bg-accent",
  waiting: "bg-warning",
  failed: "bg-danger",
  off: "border border-foreground/40",
  never: "bg-border",
};

/** A text as the guest reads it, with what nobody has filled in marked where it stands. */
export function GuestText({ text, locale }: { text: string; locale: string }) {
  const t = useTranslations("automatic");
  return (
    <p dir="auto" lang={locale} className="wrap-anywhere whitespace-pre-wrap">
      {gaps(text, fieldWords(t)).map((p, i) =>
        p.missing ? (
          <mark
            key={i}
            className="rounded bg-warning-soft px-1 font-medium text-warning-soft-foreground"
          >
            {p.text}
          </mark>
        ) : (
          p.text
        ),
      )}
    </p>
  );
}

/** One message: when it goes, or why not, over the words themselves. */
function Bubble({
  m,
  look,
  fate,
  name,
  act,
}: {
  m: LookedMessage;
  look: GuestLook;
  fate: Fate;
  name: ReactNode;
  act: ReactNode;
}) {
  const t = useTranslations("automatic");
  const locale = useLocale();
  // a door code is there when it is there; everything else somebody can write down today
  const lacks =
    fate.tone === "sent" || fate.tone === "never"
      ? []
      : m.missing.filter((f) => !(m.step?.do === "expect" && f.startsWith("access.")));
  const fill = lacks.map((f) => fillHref(f, look)).find((h) => h !== null);
  return (
    <li
      className="flex flex-col items-start gap-1.5"
      data-testid="guest-message"
      data-message={m.id}
      data-tone={fate.tone}
    >
      <p className="flex items-center gap-2 text-xs text-muted">
        <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", DOT[fate.tone])} />
        <span>{fate.text}</span>
      </p>
      <div
        className={cn(
          "max-w-[94%] rounded-2xl rounded-ss-sm bg-surface px-3.5 py-2.5 text-sm leading-normal",
          fate.tone === "off" || fate.tone === "never"
            ? "border border-dashed border-foreground/25 text-muted"
            : "border border-border",
        )}
      >
        <GuestText text={m.text} locale={m.locale} />
      </div>
      {lacks.length > 0 ? (
        <p className="text-xs text-warning-soft-foreground" data-testid="message-lacks">
          {t("lacksLine", { fields: lackWords(t, lacks, locale) })}{" "}
          {fill ? (
            <Link href={fill} className="font-semibold underline">
              {t("fill")}
            </Link>
          ) : null}
        </p>
      ) : null}
      {name || act ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
          {name}
          {act}
        </div>
      ) : null}
    </li>
  );
}

/** The days a stay turns on, between the messages. */
function Anchor({ children }: { children: ReactNode }) {
  return (
    <li className="flex items-center gap-3 text-xs font-semibold">
      <span aria-hidden="true" className="h-px flex-1 bg-border" />
      <span>{children}</span>
      <span aria-hidden="true" className="h-px flex-1 bg-border" />
    </li>
  );
}

/** Everything one guest reads, in the order they live through the stay (spec 09 §9.5). */
export function GuestMessages({
  look,
  editable = false,
  alone = false,
  act,
}: {
  look: GuestLook;
  /** Names lead to the editor. */
  editable?: boolean;
  /** One message is being written: it is shown whoever the guest is. */
  alone?: boolean;
  /** What can be done about a message where this is shown. */
  act?: (m: LookedMessage, fate: Fate) => ReactNode;
}) {
  const t = useTranslations("automatic");
  const locale = useLocale();
  const fates = look.messages.map((m) => ({ m, fate: fateOf(t, m, look, locale, alone) }));
  const told = fates.filter((f) => alone || f.fate.tone !== "never");
  const not = fates.filter((f) => !alone && f.fate.tone === "never");
  const arrives = localToInstant(look.arrivalDate, look.checkInTime, look.timezone);
  const leaves = localToInstant(look.departureDate, look.checkOutTime, look.timezone);
  const nameOf = (m: LookedMessage): ReactNode =>
    editable && m.id ? (
      <Link href={`/inbox/automation/${m.id}`} className="font-semibold hover:underline">
        <bdi>{m.name}</bdi>
      </Link>
    ) : m.name ? (
      <bdi>{m.name}</bdi>
    ) : null;
  const line = (m: LookedMessage, fate: Fate) => (
    <Bubble
      key={m.id || "draft"}
      m={m}
      look={look}
      fate={fate}
      name={alone ? null : nameOf(m)}
      act={act?.(m, fate)}
    />
  );
  const between = (from: number, to: number) =>
    told
      .filter(({ m }) => m.plannedMs >= from && m.plannedMs < to)
      .map(({ m, fate }) => line(m, fate));
  return (
    <div className="flex flex-col gap-4">
      <ol className="flex flex-col gap-4" data-testid="guest-messages">
        {between(-Infinity, arrives)}
        <Anchor>
          {t("arrives", { day: day(look.arrivalDate, locale), time: clock(look.checkInTime) })}
        </Anchor>
        {between(arrives, leaves)}
        <Anchor>
          {t("leaves", { day: day(look.departureDate, locale), time: clock(look.checkOutTime) })}
        </Anchor>
        {between(leaves, Infinity)}
      </ol>
      {not.length > 0 ? (
        <details className="text-sm" data-testid="not-for-them">
          <summary className="cursor-pointer font-semibold text-muted pointer-coarse:min-h-11">
            {t("notForThem", { n: not.length })}
          </summary>
          <ul className="mt-2 flex flex-col gap-1.5">
            {not.map(({ m, fate }) => (
              <li key={m.id} className="text-xs text-muted" data-message={m.id}>
                {nameOf(m)}
                <span className="block">{fate.text}</span>
                {act?.(m, fate)}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

/** Whose messages are shown: a guest of these weeks, or somebody invented at a place. */
export function GuestPicker({
  guests,
  places,
  look,
  onPick,
  busy = false,
}: {
  guests: readonly JourneyGuest[];
  places: ReadonlyArray<{ id: string; title: string }>;
  look: GuestLook | null;
  onPick: (whose: Whose) => void;
  busy?: boolean;
}) {
  const t = useTranslations("automatic.look");
  const locale = useLocale();
  const value = look ? (look.bookingId ?? `place:${look.propertyId}`) : "";
  const known = guests.some((g) => g.bookingId === look?.bookingId);
  const nameOf = (g: {
    name: string | null;
    propertyTitle: string;
    arrivalDate: string;
    departureDate: string;
  }) =>
    t("guest", {
      name: g.name ?? t("noName"),
      place: g.propertyTitle,
      dates: shortStay(g.arrivalDate, g.departureDate, locale),
    });
  return (
    <Select
      aria-label={t("pick")}
      value={value}
      disabled={busy}
      onChange={(v) =>
        onPick(
          v.startsWith("place:") ? { guest: null, place: v.slice(6) } : { guest: v, place: null },
        )
      }
      options={[
        // came here from a reservation further away
        ...(look?.bookingId && !known ? [{ value: look.bookingId, label: nameOf(look) }] : []),
        ...guests.map((g) => ({
          value: g.bookingId,
          label: nameOf(g),
          group: t(`groups.${g.when}`),
        })),
        ...places.map((p) => ({
          value: `place:${p.id}`,
          label: t("example", { place: p.title }),
          group: t("groups.example"),
        })),
      ]}
      testId="guest-picker"
    />
  );
}

/** Who that is, in one line: the place, the days, the channel, the language they read. */
export function GuestLine({ look }: { look: GuestLook }) {
  const t = useTranslations("automatic.look");
  const locale = useLocale();
  const languages = [...new Set(look.messages.map((m) => m.locale))];
  return (
    <p className="text-xs text-muted">
      <Dotted
        parts={[
          look.propertyTitle,
          shortStay(look.arrivalDate, look.departureDate, locale),
          channelLabel(look.provider, t("direct")),
          languages.length === 1 ? languageName(languages[0]!, locale) : null,
        ]}
      />
    </p>
  );
}
