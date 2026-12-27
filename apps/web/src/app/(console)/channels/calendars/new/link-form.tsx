"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { calendarAddress } from "@pms/core";
import {
  guideFor,
  guideName,
  GUIDES,
  guideSteps,
  leftOutLines,
  problemText,
  type Guide,
  type SayLinks,
} from "@/components/calendar-link-text";
import { CalendarNightsList } from "@/components/calendar-nights";
import {
  Alert,
  announce,
  Button,
  Card,
  cn,
  FieldError,
  Input,
  Label,
  Select,
} from "@/components/ui";
import type { CalendarLinkView, CalendarListing, CalendarPreview } from "@/server/calendar-links";
import { linkCalendarAction, previewCalendarAction } from "../calendars.actions";

const SHOWN = 6;

/**
 * Two steps on one page: the address, then what is behind it. The second step is the reason
 * for the first: a host sees the guests of the other site, and what linking them does here,
 * before a single night is closed.
 */
export function LinkForm({
  listings,
  link,
  listing,
}: {
  listings: readonly CalendarListing[];
  /** The link that gets a new address; null for a new one. */
  link: CalendarLinkView | null;
  listing: string | null;
}) {
  const t = useTranslations("calendarLinks");
  const say = t as unknown as SayLinks;
  const router = useRouter();
  const only = listings.length === 1 ? listings[0]!.roomTypeId : null;
  const [roomTypeId, setRoomTypeId] = useState(link?.roomTypeId ?? listing ?? only ?? "");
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

  const wanted = () => ({
    propertyId: at!.propertyId,
    roomTypeId,
    address,
    ...(link ? { linkId: link.id } : {}),
  });
  const failed = () => setProblem(t("form.failed"));

  const read = () => {
    if (!at) return setProblem(t("form.pickListing"));
    setProblem(null);
    look(async () => {
      try {
        const r = await previewCalendarAction(wanted());
        if (!r.ok) return setProblem(problemText(r.problem, r.site, say));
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
          return setProblem(problemText(r.problem, r.site, say));
        }
        announce(t("saved.title", { site: name }));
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
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            read();
          }}
        >
          {link ? (
            <p className="text-sm">
              <bdi className="font-semibold">{link.listing}</bdi>
            </p>
          ) : (
            <Select
              label={t("form.listing")}
              name="listing"
              value={roomTypeId}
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
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="calendar-address">{t("form.address")}</Label>
            <Input
              id="calendar-address"
              name="address"
              value={address}
              onChange={(e) => {
                setAddress(e.target.value);
                setPreview(null);
                setProblem(null);
              }}
              inputMode="url"
              dir="ltr"
              spellCheck={false}
              autoComplete="off"
              autoCapitalize="off"
              aria-invalid={problem ? true : undefined}
              aria-describedby="calendar-address-hint calendar-address-err"
              data-testid="calendar-address"
            />
            <p id="calendar-address-hint" className="text-xs text-muted">
              {t("form.addressHint")}
            </p>
            <FieldError id="calendar-address-err">{problem}</FieldError>
          </div>
          {preview ? null : (
            <Button type="submit" className="self-start" disabled={looking} data-testid="look">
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
              {t("form.for", { listing: at?.title ?? link?.listing ?? "" })}
              {preview.title && preview.title !== preview.name ? (
                <>
                  {" · "}
                  <bdi>{preview.title}</bdi>
                </>
              ) : null}
            </p>
          </div>
          {preview.connected ? (
            <Alert tone="warning" live={false} title={t("connected.title", { site: preview.name })}>
              {t("connected.body")}
            </Alert>
          ) : null}
          <Sums preview={preview} takeClosed={takeClosed} />
          <Choice preview={preview} takeClosed={takeClosed} onChange={setTakeClosed} />
          <Nights preview={preview} takeClosed={takeClosed} />
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="calendar-name">{t("form.name")}</Label>
            <Input
              id="calendar-name"
              value={name}
              maxLength={80}
              onChange={(e) => setName(e.target.value)}
              aria-describedby="calendar-name-hint"
              className="max-w-sm"
              data-testid="calendar-name"
            />
            <p id="calendar-name-hint" className="text-xs text-muted">
              {t("form.nameHint")}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={keep} disabled={saving} data-testid="link-calendar">
              {saving ? t("form.saving") : t(link ? "form.saveMove" : "form.save")}
            </Button>
            <Button
              variant="ghost"
              disabled={saving}
              onClick={() => {
                setPreview(null);
                document.getElementById("calendar-address")?.focus();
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

/** What it comes to, before anybody reads a list. */
function Sums({ preview, takeClosed }: { preview: CalendarPreview; takeClosed: boolean }) {
  const t = useTranslations("calendarLinks");
  const n = (of: (x: CalendarPreview["nights"][number]) => boolean) =>
    preview.nights.filter(of).length;
  const lines = [
    { key: "stays", n: n((x) => x.outcome === "adds" && x.kind === "stay"), tone: "" },
    { key: "taken", n: n((x) => x.outcome === "adds" && x.kind === "taken"), tone: "" },
    {
      key: takeClosed ? "closed" : "open",
      n: n((x) => x.outcome === "adds" && x.kind === "closed"),
      tone: "",
    },
    { key: "same", n: n((x) => x.outcome === "same"), tone: "" },
    {
      key: "clash",
      n: n((x) => x.outcome === "clash"),
      tone: "font-semibold text-danger",
    },
  ].filter((l) => l.n > 0);
  const left = leftOutLines(preview.left, t as unknown as SayLinks);
  return (
    <div className="flex flex-col gap-2 text-sm" data-testid="link-sums">
      {lines.length === 0 ? (
        <p>
          {t("nights.none")} {t("nights.noneHint", { site: preview.name })}
        </p>
      ) : (
        <ul className="flex flex-col gap-1">
          {lines.map((l) => (
            <li key={l.key} className={cn("flex items-baseline gap-2", l.tone)} data-sum={l.key}>
              <span
                aria-hidden="true"
                className={cn(
                  "h-1.5 w-1.5 shrink-0 -translate-y-0.5 rounded-full",
                  l.key === "clash" ? "bg-danger" : "bg-accent",
                )}
              />
              {t(`form.sums.${l.key as "stays"}`, { n: l.n })}
            </li>
          ))}
        </ul>
      )}
      {lines.some((l) => l.key === "clash") ? (
        <p className="text-muted">{t("form.clashHint")}</p>
      ) : null}
      {left.length > 0 ? (
        <p className="text-muted">
          {t("leftOut.title")} {left.join("; ")}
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
  const t = useTranslations("calendarLinks");
  const site = preview.name;
  if (preview.tellsApart === false)
    return <p className="text-sm text-muted">{t("from.sameWords", { site })}</p>;
  if (!preview.nights.some((n) => n.kind === "closed")) return null;
  return (
    <label className="flex items-start gap-2.5 text-sm">
      <input
        type="checkbox"
        checked={takeClosed}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 h-4.5 w-4.5 shrink-0 rounded-md border-border accent-accent"
        data-testid="take-closed"
      />
      <span>
        <span className="font-medium">{t("from.takeClosed", { site })}</span>
        <span className="block text-muted">{t("from.takeClosedHint")}</span>
      </span>
    </label>
  );
}

function Nights({ preview, takeClosed }: { preview: CalendarPreview; takeClosed: boolean }) {
  const t = useTranslations("calendarLinks");
  const locale = useLocale();
  const [all, setAll] = useState(false);
  if (preview.nights.length === 0) return null;
  // whoever clashes is why somebody reads this list
  const rows = [...preview.nights].sort(
    (a, b) => Number(b.outcome === "clash") - Number(a.outcome === "clash"),
  );
  const more = rows.length - SHOWN;
  return (
    <div>
      <CalendarNightsList
        nights={all ? rows : rows.slice(0, SHOWN)}
        site={preview.name}
        say={t as unknown as SayLinks}
        locale={locale}
        takeClosed={takeClosed}
      />
      {more > 0 && !all ? (
        <Button size="sm" variant="ghost" className="mt-2" onClick={() => setAll(true)}>
          {t("nights.more", { n: more })}
        </Button>
      ) : null}
    </div>
  );
}

/**
 * "Where do I find it?", for the site somebody has open in the other tab: the one they pick, or
 * the one the pasted address belongs to, which is most of all of use when it is the wrong page.
 */
function WhereToFind({ address }: { address: string }) {
  const t = useTranslations("calendarLinks");
  const say = t as unknown as SayLinks;
  const [picked, setPicked] = useState<Guide | null>(null);
  const { site } = calendarAddress(address);
  const guide = picked ?? (site && site !== "other" ? guideFor(site) : "airbnb");
  return (
    <fieldset className="border-t border-border pt-4">
      <legend className="float-left mb-3 w-full text-sm font-semibold">{t("form.find")}</legend>
      <div className="clear-both flex flex-wrap gap-2">
        {GUIDES.map((g) => (
          <label
            key={g}
            className="cursor-pointer rounded-full border border-border-control px-3 py-1.5 text-sm has-checked:border-accent has-checked:bg-selected has-checked:font-semibold has-focus-visible:outline-2 has-focus-visible:outline-accent pointer-coarse:py-2.5"
          >
            <input
              type="radio"
              name="guide"
              value={g}
              checked={guide === g}
              onChange={() => setPicked(g)}
              className="sr-only"
            />
            {guideName(g, say)}
          </label>
        ))}
      </div>
      <ol className="mt-3 flex list-decimal flex-col gap-1 ps-5 text-sm" aria-live="polite">
        {guideSteps("get", guide, say).map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ol>
    </fieldset>
  );
}
