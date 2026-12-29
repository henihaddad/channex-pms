"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { latinDigits } from "@pms/core";
import { useChanges } from "@/components/changes";
import { Button, Checkbox, Dialog, TextareaField } from "@/components/ui";
import type { ContactLine, GuestContactLines } from "@/server/guests";
import {
  barGuestAction,
  guestContactAction,
  guestNewsAction,
  putBarBackAction,
  separateGuestAction,
  welcomeGuestAction,
} from "../guests.actions";

/**
 * "Do not host again", with the reason that everybody who works with bookings will read (GST-5).
 * With `why` it changes the reason there is.
 */
export function BarGuest({ id, why }: { id: string; why?: string }) {
  const t = useTranslations("guests.bar");
  const tp = useTranslations("perPlace");
  const { busy, change } = useChanges();
  const [open, setOpen] = useState(false);
  // what was typed is still there when it could not be saved
  const [typed, setTyped] = useState(why ?? "");
  const close = () => setOpen(false);
  const save = (said: string) => {
    let before = "";
    setTyped(said);
    close();
    change(
      async () => {
        before = await barGuestAction({ guestId: id, why: said });
      },
      t(why === undefined ? "saved" : "reasonSaved"),
      { back: () => putBarBackAction({ guestId: id, kept: before }) },
    );
  };
  return (
    <>
      <Button
        variant={why === undefined ? "danger" : "secondary"}
        size="sm"
        onClick={() => setOpen(true)}
        disabled={busy}
        data-testid="open-bar"
      >
        {t(why === undefined ? "open" : "change")}
      </Button>
      <Dialog open={open} onClose={close} title={t(why === undefined ? "title" : "change")}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            save(String(new FormData(e.currentTarget).get("why")));
          }}
          className="flex flex-col gap-4"
        >
          <TextareaField
            id="bar-why"
            name="why"
            label={t("why")}
            description={t("whyHint")}
            defaultValue={typed}
            rows={3}
            required
            maxLength={1000}
          />
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="secondary" onClick={close}>
              {tp("cancel")}
            </Button>
            <Button
              type="submit"
              variant={why === undefined ? "danger" : "primary"}
              data-testid="bar-guest"
            >
              {t(why === undefined ? "go" : "save")}
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}

/** Taken back in one press, with the way back to the reason. */
export function WelcomeGuest({ id, name }: { id: string; name: string }) {
  const t = useTranslations("guests.bar");
  const { busy, change } = useChanges();
  const welcome = () => {
    let before = "";
    change(
      async () => {
        before = await welcomeGuestAction({ guestId: id });
      },
      t("welcomed", { name }),
      { back: () => putBarBackAction({ guestId: id, kept: before }) },
    );
  };
  return (
    <Button
      variant="secondary"
      size="sm"
      onClick={welcome}
      disabled={busy}
      data-testid="welcome-guest"
    >
      {t("welcome")}
    </Button>
  );
}

/** They want no news any more, or do again. */
export function GuestNews({ id, refused }: { id: string; refused: boolean }) {
  const t = useTranslations("guests.reach");
  const { busy, change } = useChanges();
  const say = () => {
    let before: string | null = null;
    change(
      async () => {
        before = await guestNewsAction({ guestId: id, refused: refused ? null : "now" });
      },
      t(refused ? "resumed" : "stopped"),
      { back: () => guestNewsAction({ guestId: id, refused: before }) },
    );
  };
  return (
    <Button variant="secondary" size="sm" onClick={say} disabled={busy} data-testid="change-news">
      {t(refused ? "again" : "stop")}
    </Button>
  );
}

/** Their addresses and numbers, for whoever may read them and once they ask: each look is written down. */
export function ReachGuest({ id }: { id: string }) {
  const t = useTranslations("guests.reach");
  const [lines, setLines] = useState<GuestContactLines | null>(null);
  const [pending, start] = useTransition();
  if (!lines)
    return (
      <Button
        variant="secondary"
        size="sm"
        disabled={pending}
        onClick={() => start(async () => setLines(await guestContactAction(id)))}
        data-testid="reveal-contact"
      >
        {t(pending ? "showing" : "show")}
      </Button>
    );
  const all = [
    ...lines.emails.map((l) => ({ ...l, href: `mailto:${l.value}` })),
    ...lines.phones.map((l) => ({
      ...l,
      href: `tel:${latinDigits(l.value).replaceAll(/[^+\d]/g, "")}`,
    })),
  ];
  return (
    <ul className="flex flex-col gap-1.5" data-testid="guest-contact" aria-live="polite">
      {all.length === 0 ? <li className="text-muted">{t("nothing")}</li> : null}
      {all.map((l) => (
        <Way key={l.href} {...l} hint={l.lent ? t("lent") : null} />
      ))}
    </ul>
  );
}

function Way({ value, href, hint }: ContactLine & { href: string; hint: string | null }) {
  return (
    <li className="min-w-0 wrap-anywhere">
      <a href={href} className="font-semibold text-accent hover:underline">
        <bdi>{value}</bdi>
      </a>
      {hint ? <span className="block text-xs text-muted">{hint}</span> : null}
    </li>
  );
}

/** Stays that were somebody else's: they leave together, with a page of their own (GST-2). */
export function SeparateStays({
  id,
  stays,
}: {
  id: string;
  /** Each way they booked, and what it was. */
  stays: ReadonlyArray<{ row: string; name: string; line: string }>;
}) {
  const t = useTranslations("guests.split");
  const [chosen, setChosen] = useState<readonly string[]>([]);
  const [pending, start] = useTransition();
  const all = chosen.length === stays.length;
  return (
    <details data-testid="split-guest">
      <summary className="cursor-pointer font-semibold text-accent">{t("open")}</summary>
      <p className="mt-2 text-xs text-muted">{t("hint")}</p>
      <div className="mt-3 flex flex-col items-start gap-3">
        {stays.map((s) => (
          <Checkbox
            key={s.row}
            checked={chosen.includes(s.row)}
            onChange={(yes) =>
              setChosen((now) => (yes ? [...now, s.row] : now.filter((row) => row !== s.row)))
            }
            description={s.line}
          >
            <bdi className="font-semibold">{s.name}</bdi>
          </Checkbox>
        ))}
        {all ? <p className="text-xs text-warning-soft-foreground">{t("notAll")}</p> : null}
        <Button
          variant="secondary"
          disabled={pending || chosen.length === 0 || all}
          onClick={() => start(async () => separateGuestAction({ guestId: id, rows: [...chosen] }))}
          data-testid="split-submit"
        >
          {t("go")}
        </Button>
      </div>
    </details>
  );
}
