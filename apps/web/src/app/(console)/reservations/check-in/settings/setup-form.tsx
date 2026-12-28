"use client";

import { useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { realDate, type Authority, type CheckInSettings } from "@pms/core";
import { May, ReadOnly } from "@/components/doors";
import Link from "@/components/link";
import { Alert, announce, Button, Card, Select } from "@/components/ui";
import type { CheckInSetup, SetupListing } from "@/server/check-in-setup";
import { saveCheckInAction, saveListingCheckInAction } from "../check-in.actions";
import { AskedPanel } from "./asked-panel";
import { RulesEditor } from "./rules-editor";

type View = Pick<CheckInSetup, "today" | "listings" | "listing" | "settings" | "sample">;
type Note = { tone: "success" | "error"; text: string };
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const PAGE = "/reservations/check-in/settings";

/** The listings of one country, as the registration sees them. */
export interface Group {
  country: string;
  authority: Authority | null;
  listings: number;
}
export function groupsOf(listings: readonly SetupListing[]): Group[] {
  const by = new Map<string, Group>();
  for (const l of listings) {
    if (!l.country) continue;
    const g = by.get(l.country) ?? { country: l.country, authority: l.authority, listings: 0 };
    by.set(l.country, { ...g, listings: g.listings + 1 });
  }
  return [...by.values()].sort(
    (a, b) =>
      Number(b.authority !== null) - Number(a.authority !== null) || b.listings - a.listings,
  );
}

/**
 * The questions as five switches, for every listing or for one of them. What each of them means
 * for a guest is worked out next to them while they move, before anything is saved.
 */
export function SetupForm({
  setup,
  languages,
  countries,
}: {
  setup: View;
  languages: Readonly<Record<string, string>>;
  countries: Readonly<Record<string, string>>;
}) {
  const t = useTranslations("checkInSetup");
  const router = useRouter();
  const { listing, listings } = setup;
  const [base, setBase] = useState(setup.settings);
  const [settings, setSettings] = useState(setup.settings);
  const [note, setNote] = useState<Note | null>(null);
  const [busy, act] = useTransition();
  if (!same(base, setup.settings)) {
    // saved, or changed by a colleague: the form shows what is stored
    setBase(setup.settings);
    setSettings(setup.settings);
  }
  const covered = listing ? [listing] : listings.filter((l) => !l.own);
  const groups = groupsOf(covered);
  const homeless = covered.filter((l) => !l.country);
  const noText = settings.rules.ask && Object.values(settings.rules.texts).every((x) => !x.trim());
  const noDay = settings.register && realDate(settings.registerFrom) === null;
  const dirty = !same(settings, setup.settings);
  const change = (patch: Partial<CheckInSettings>) => {
    setNote(null);
    setSettings((s) => ({ ...s, ...patch }));
  };
  const store = (next: CheckInSettings | null) =>
    act(async () => {
      const r = await (
        listing
          ? saveListingCheckInAction({ propertyId: listing.id, settings: next })
          : saveCheckInAction({ settings: next ?? settings })
      ).catch(() => null);
      const text = r?.ok ? t(next === null ? "listing.follows" : "bar.saved") : t("bar.failed");
      setNote({ tone: r?.ok ? "success" : "error", text });
      announce(text);
    });

  return (
    <section aria-label={t("title")} className="flex flex-col gap-5">
      {listings.length > 1 ? (
        <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
          <Select
            label={t("listing.for")}
            value={listing?.id ?? ""}
            onChange={(id) => router.push(id ? `${PAGE}?listing=${id}` : PAGE, { scroll: false })}
            className="w-full sm:w-72"
            testId="setup-listing"
          >
            <option value="">{t("listing.all")}</option>
            {listings.map((l) => (
              <option key={l.id} value={l.id}>
                {l.own ? t("listing.ownMark", { listing: l.title }) : l.title}
              </option>
            ))}
          </Select>
          {listing ? (
            <p className="flex min-w-0 flex-1 basis-64 flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted sm:pb-2">
              {listing.own ? t("listing.isOwn") : t("listing.isShared")}
              {listing.own ? (
                <May do="property:update">
                  {" "}
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={busy}
                    onClick={() => store(null)}
                    data-testid="setup-follow"
                  >
                    {t("listing.follow")}
                  </Button>
                </May>
              ) : null}
            </p>
          ) : null}
        </div>
      ) : null}
      {note ? <Alert tone={note.tone}>{note.text}</Alert> : null}

      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        <Card title={t("ask.title")}>
          <ReadOnly unless="property:update">
            {" "}
            <div className="flex flex-col divide-y divide-border">
              <Switch
                name="arrival"
                on={settings.arrival}
                onChange={(arrival) => change({ arrival })}
              />
              <Switch name="names" on={settings.names} onChange={(names) => change({ names })} />
              <Switch
                id="register"
                name="register"
                on={settings.register}
                onChange={(register) =>
                  change({ register, registerFrom: settings.registerFrom ?? setup.today })
                }
              >
                <ul
                  className="flex flex-col gap-1.5 text-[13px] text-muted"
                  data-testid="register-where"
                >
                  {groups.map((g) => (
                    <li key={g.country}>
                      <strong className="font-semibold text-foreground">
                        {countries[g.country] ?? g.country}
                      </strong>{" "}
                      ·{" "}
                      {t("register.listings", {
                        n: g.listings,
                        what: g.authority
                          ? t(`register.what.${g.authority}`)
                          : t("register.unknown"),
                      })}
                    </li>
                  ))}
                  {homeless.length > 0 ? (
                    <li className="text-warning">
                      {t("register.noCountry")}{" "}
                      {homeless.slice(0, 6).map((l, i) => (
                        <span key={l.id}>
                          {i > 0 ? ", " : null}
                          <Link
                            href={`/properties/${l.id}#settings`}
                            className="font-semibold underline"
                          >
                            <bdi>{l.title}</bdi>
                          </Link>
                        </span>
                      ))}
                      {homeless.length > 6 ? ` +${homeless.length - 6}` : null}
                    </li>
                  ) : null}
                </ul>
                {settings.register && groups.some((g) => g.authority) ? (
                  <div className="flex flex-col gap-1">
                    <label className="flex flex-wrap items-center gap-2 text-sm">
                      {t("register.from")}
                      <input
                        type="date"
                        value={settings.registerFrom ?? ""}
                        onChange={(e) => change({ registerFrom: e.target.value || null })}
                        aria-invalid={noDay || undefined}
                        aria-describedby="register-from-hint"
                        data-testid="register-from"
                        className="h-9 rounded-control border border-border-control bg-surface px-2.5 text-sm tabular-nums aria-invalid:border-danger pointer-coarse:h-11"
                      />
                    </label>
                    <p id="register-from-hint" className="text-xs text-muted">
                      {t("register.fromHint")}
                    </p>
                  </div>
                ) : null}
              </Switch>
              <Switch
                name="rules"
                on={settings.rules.ask}
                onChange={(ask) => change({ rules: { ...settings.rules, ask } })}
              />
              <Switch
                name="hold"
                on={settings.holdCode}
                onChange={(holdCode) => change({ holdCode })}
              />
            </div>
          </ReadOnly>
        </Card>
        <AskedPanel settings={settings} groups={groups} languages={languages} />
      </div>

      {settings.rules.ask ? (
        <RulesEditor
          rules={settings.rules}
          languages={languages}
          sample={setup.sample}
          missing={noText}
          onChange={(rules) => change({ rules })}
        />
      ) : null}

      {dirty ? (
        <div
          className="sticky bottom-20 z-10 flex flex-wrap items-center gap-3 rounded-card border border-border bg-surface p-3 ps-5 shadow-float lg:bottom-4"
          data-testid="setup-save-bar"
        >
          <p className="min-w-0 flex-1 basis-56 text-sm font-semibold">
            {noText
              ? t("rules.needed")
              : noDay
                ? t("register.needed")
                : listing && !listing.own
                  ? t("bar.unsavedOwn", { listing: listing.title })
                  : t("bar.unsaved")}
          </p>
          <Button
            variant="secondary"
            size="sm"
            disabled={busy}
            onClick={() => setSettings(setup.settings)}
          >
            {t("bar.discard")}
          </Button>
          <Button
            size="sm"
            disabled={busy || noText || noDay}
            aria-busy={busy || undefined}
            onClick={() => store(settings)}
            data-testid="save-setup"
          >
            {busy ? t("bar.saving") : t("bar.save")}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

/** One question, with what it means; whatever belongs to it stays under it. */
function Switch({
  id,
  name,
  on,
  onChange,
  children,
}: {
  id?: string;
  name: "arrival" | "names" | "register" | "rules" | "hold";
  on: boolean;
  onChange: (on: boolean) => void;
  children?: ReactNode;
}) {
  const t = useTranslations("checkInSetup.ask");
  return (
    <div id={id} className="flex scroll-mt-24 flex-col gap-3 py-4 first:pt-0 last:pb-0">
      <label className="flex cursor-pointer items-start gap-3 text-sm">
        <input
          type="checkbox"
          checked={on}
          onChange={(e) => onChange(e.target.checked)}
          aria-describedby={`ask-${name}-hint`}
          data-testid={`ask-${name}`}
          className="mt-0.5 h-4.5 w-4.5 shrink-0 rounded-md border-border accent-accent"
        />
        <span>
          <span className="block font-semibold">{t(`${name}.name`)}</span>
          <span id={`ask-${name}-hint`} className="block text-[13px] leading-relaxed text-muted">
            {t(`${name}.hint`)}
          </span>
        </span>
      </label>
      {children ? <div className="flex flex-col gap-3 ps-7.5">{children}</div> : null}
    </div>
  );
}
