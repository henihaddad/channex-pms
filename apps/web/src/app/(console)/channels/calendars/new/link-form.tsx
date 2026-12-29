"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { calendarAddress } from "@pms/core";
import { Alert, announce, Button, Card, Checkbox, cn, Field, Select } from "@/components/ui";
import {
  guideFor,
  guideName,
  GUIDES,
  guideSteps,
  leftOutLines,
  problemText,
  sumsOf,
  withoutClosed,
  type Guide,
} from "@/lib/calendar-links";
import type { CalendarLinkView, CalendarListing, CalendarPreview } from "@/server/calendar-links";
import { linkCalendarAction, previewCalendarAction } from "../calendars.actions";
import { NightsTable } from "../nights-table";

/**
 * Two steps on one page: the address, then what is behind it. The second step is the reason for the
 * first: a host sees the guests of the other site, and what linking them does here, before a single
 * night is closed.
 */
export function LinkForm({
  listings,
  link,
  listing,
}: {
  listings: readonly CalendarListing[];
  /** The link that gets a new address; null for a new one. */
  link: CalendarLinkView | null;
  /** The listing to start with, when somebody comes from its page. */
  listing: string | null;
}) {
  const t = useTranslations("calendarLinks");
  const router = useRouter();
  const only = listings.length === 1 ? listings[0]!.roomTypeId : "";
  const [roomTypeId, setRoomTypeId] = useState(link?.roomTypeId ?? listing ?? only);
  const [address, setAddress] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [preview, setPreview] = useState<CalendarPreview | null>(null);
  const [takeClosed, setTakeClosed] = useState(link?.takeClosed ?? true);
  const [name, setName] = useState(link?.name ?? "");
  const [looking, look] = useTransition();
  const [saving, save] = useTransition();
  const found = useRef<HTMLHeadingElement>(null);
  const at = listings.find((l) => l.roomTypeId === roomTypeId) ?? null;

  // what was found is news further down the page: the reader is taken there
  useEffect(() => {
    if (preview) found.current?.focus();
  }, [preview]);

  const failed = () => setProblem(t("form.failed"));
  const wanted = () => ({
    propertyId: at!.propertyId,
    roomTypeId,
    address,
    ...(link ? { linkId: link.id } : {}),
  });
  const read = () => {
    if (!at) return;
    setProblem(null);
    look(async () => {
      try {
        const r = await previewCalendarAction(wanted());
        if (!r.ok) return setProblem(problemText(r.problem, r.site, t));
        setPreview(r.preview);
        if (!link) setName(r.preview.name);
      } catch {
        failed();
      }
    });
  };
  const keep = () => {
    setProblem(null);
    save(async () => {
      try {
        const r = await linkCalendarAction({ ...wanted(), name: name.trim(), takeClosed });
        if (!r.ok) {
          setPreview(null);
          return setProblem(problemText(r.problem, r.site, t));
        }
        announce(t("saved.title", { site: name.trim() || preview!.name }));
        router.push(`/channels/calendars/${r.id}${link ? "" : "?new=1"}`);
      } catch {
        failed();
      }
    });
  };

  return (
    <>
      <Card className="flex flex-col gap-5" data-testid="link-address">
        <form
          className="flex flex-col items-start gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            read();
          }}
        >
          {link ? (
            <p className="text-sm font-semibold">
              <bdi>{link.listing}</bdi>
            </p>
          ) : (
            <Select
              label={t("form.listing")}
              name="listing"
              value={at ? roomTypeId : ""}
              onChange={(v) => {
                setRoomTypeId(v);
                setPreview(null);
              }}
              placeholder={t("form.pickListing")}
              required
              options={listings.map((l) => ({ value: l.roomTypeId, label: l.title }))}
              testId="link-listing"
            />
          )}
          <Field
            label={t("form.address")}
            name="address"
            value={address}
            onChange={(v) => {
              setAddress(v);
              setPreview(null);
              setProblem(null);
            }}
            description={t("form.addressHint")}
            error={preview ? null : problem}
            inputMode="url"
            dir="ltr"
            autoComplete="off"
            spellCheck={false}
            testId="calendar-address"
          />
          {preview ? null : (
            <Button type="submit" disabled={looking} data-testid="look">
              {looking ? t("form.looking") : t("form.look")}
            </Button>
          )}
        </form>
        {preview ? null : <WhereToFind address={address} />}
      </Card>
      {preview ? (
        <Card className="flex flex-col gap-5" data-testid="link-preview">
          <div>
            <h2 ref={found} tabIndex={-1} className="text-base font-bold outline-none">
              {t("form.found", { site: preview.name })}
            </h2>
            <p className="text-sm text-muted">
              {t("form.for", { listing: preview.link.listing })}
              {preview.title && preview.title !== preview.name ? (
                <>
                  {" · "}
                  <bdi>{preview.title}</bdi>
                </>
              ) : null}
            </p>
          </div>
          {preview.link.connected ? (
            <Alert tone="warning" live={false} title={t("connected.title", { site: preview.name })}>
              {t("connected.body")}
            </Alert>
          ) : null}
          <Sums preview={preview} takeClosed={takeClosed} />
          <Choice preview={preview} takeClosed={takeClosed} onChange={setTakeClosed} />
          {preview.nights.length > 0 ? (
            <NightsTable
              nights={takeClosed ? preview.nights : withoutClosed(preview.nights)}
              site={preview.name}
              rooms={preview.link.rooms}
              first={6}
            />
          ) : null}
          <Field
            label={t("name")}
            name="name"
            value={name}
            onChange={setName}
            description={t("nameHint")}
            required={false}
            maxLength={80}
            className="max-w-sm"
            testId="calendar-name"
          />
          {problem ? <Alert>{problem}</Alert> : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={keep} disabled={saving} data-testid="link-calendar">
              {saving ? t("form.saving") : t(link ? "form.saveMove" : "form.save")}
            </Button>
            <Button
              variant="ghost"
              disabled={saving}
              onClick={() => {
                setPreview(null);
                document.getElementById("field-address")?.focus();
              }}
            >
              {t("form.change")}
            </Button>
          </div>
        </Card>
      ) : null}
    </>
  );
}

const URGENT = ["shut", "clash"];

/** What it comes to, before anybody reads a list. */
function Sums({ preview, takeClosed }: { preview: CalendarPreview; takeClosed: boolean }) {
  const t = useTranslations("calendarLinks");
  const { rooms, left } = preview.link;
  const nights = takeClosed ? preview.nights : withoutClosed(preview.nights);
  const lines = sumsOf(nights, preview.gone);
  const has = (key: string) => lines.some((l) => l.key === key);
  const out = leftOutLines(left, t);
  return (
    <div className="flex flex-col gap-2 text-sm" data-testid="link-sums">
      {rooms > 1 ? <p>{t("form.several", { n: rooms })}</p> : null}
      {nights.length === 0 ? (
        <p>
          {t("nights.none")} {t("nights.noneHint", { site: preview.name })}
        </p>
      ) : null}
      <ul className="flex flex-col gap-1.5">
        {lines.map((l) => {
          const urgent = URGENT.includes(l.key);
          return (
            <li
              key={l.key}
              className={cn("flex items-baseline gap-2", urgent && "font-semibold text-danger")}
              data-sum={l.key}
              data-n={l.n}
            >
              <span
                aria-hidden="true"
                className={cn(
                  "size-1.5 shrink-0 -translate-y-0.5 rounded-full",
                  urgent ? "bg-danger" : "bg-accent",
                )}
              />
              {t(`form.sums.${l.key}`, { n: l.n, rooms })}
            </li>
          );
        })}
      </ul>
      {has("clash") ? <p className="text-muted">{t("form.clashHint")}</p> : null}
      {has("shut") ? <p className="text-muted">{t("form.shutHint")}</p> : null}
      {out.length > 0 ? (
        <p className="text-muted">
          {t("leftOut.title")} {out.join("; ")}
        </p>
      ) : null}
    </div>
  );
}

/** Nights the host closed there themselves: theirs to decide, when the site tells them apart. */
function Choice({
  preview,
  takeClosed,
  onChange,
}: {
  preview: CalendarPreview;
  takeClosed: boolean;
  onChange: (on: boolean) => void;
}) {
  const t = useTranslations("calendarLinks.from");
  const site = preview.name;
  if (preview.link.tellsApart === false)
    return <p className="text-sm text-muted">{t("sameWords", { site })}</p>;
  if (!preview.nights.some((n) => n.kind === "closed")) return null;
  return (
    <Checkbox
      checked={takeClosed}
      onChange={onChange}
      description={t("takeClosedHint")}
      testId="take-closed"
    >
      {t("takeClosed", { site })}
    </Checkbox>
  );
}

/**
 * "Where do I find it?", for the site somebody has open in the other tab: the one they pick, or the
 * one the pasted address belongs to, which is most of all of use when it is the wrong page.
 */
function WhereToFind({ address }: { address: string }) {
  const t = useTranslations("calendarLinks");
  const [picked, setPicked] = useState<Guide | null>(null);
  const { site } = calendarAddress(address);
  const guide = picked ?? (site && site !== "other" ? guideFor(site) : "airbnb");
  return (
    <div className="flex flex-col gap-3 border-t border-border pt-4">
      <Select
        label={t("form.find")}
        value={guide}
        onChange={(v) => setPicked(v as Guide)}
        options={GUIDES.map((g) => ({ value: g, label: guideName(g, t) }))}
        className="max-w-xs"
        testId="guide"
      />
      <ol className="flex list-decimal flex-col gap-1 ps-5 text-sm" aria-live="polite">
        {guideSteps("get", guide, t).map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ol>
    </div>
  );
}
