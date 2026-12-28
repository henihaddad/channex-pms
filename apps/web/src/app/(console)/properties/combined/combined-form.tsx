"use client";

import { Fragment, useRef, useState, useTransition } from "react";
import { useLocale, useTranslations } from "next-intl";
import { byCharacter } from "@pms/core";
import { Alert, Button, Card, cn, FieldError, Input, Select } from "@/components/ui";
import { nightRange } from "@/components/opportunity-text";
import { stay } from "@/lib/format";
import type {
  CombinedListing,
  CombinedListingsView,
  CombinedPreview,
  ListingChoice,
  Span,
} from "@/server/combined-listings";
import { previewCombinedAction, saveCombinedAction } from "./combined.actions";
import { HousePlan } from "./house-plan";

/** From how many listings on it pays to search them. */
const SEARCH_FROM = 9;

type Needs = Readonly<Record<string, number>>;

const fold = (x: string) =>
  x
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
/** Listings that are likely parts come first: same property, same address, same town. */
const nearness = (whole: ListingChoice | undefined, l: ListingChoice): number => {
  if (!whole) return 3;
  if (l.propertyId === whole.propertyId) return 0;
  if (l.address !== "" && l.address === whole.address) return 1;
  return l.city !== "" && fold(l.city) === fold(whole.city) ? 2 : 3;
};
const keyOf = (wholeId: string, needs: Needs) =>
  `${wholeId}|${Object.entries(needs)
    .map(([id, n]) => `${id}:${String(n)}`)
    .sort(byCharacter)
    .join()}`;

/**
 * What belongs together (spec 06 §6.7b). The house is drawn while it is put together, and the
 * calendar answers at once what would close, before anything does.
 */
export function CombinedForm({
  view,
  saved,
  wholeId: first,
}: {
  view: CombinedListingsView;
  saved: CombinedListing | null;
  wholeId: string | null;
}) {
  const t = useTranslations("combined");
  const locale = useLocale();
  const [wholeId, setWholeId] = useState(first ?? "");
  const [needs, setNeeds] = useState<Needs>(() =>
    Object.fromEntries((saved?.parts ?? []).map((p) => [p.id, p.needs])),
  );
  const [find, setFind] = useState("");
  const [preview, setPreview] = useState<{ key: string; is: CombinedPreview } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [looking, look] = useTransition();
  const [saving, save] = useTransition();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const wholes = new Set(view.combined.map((c) => c.whole.id));
  const inUse = new Set(view.combined.flatMap((c) => c.parts.map((p) => p.id)));
  const whole = view.listings.find((l) => l.id === wholeId);
  const others = view.listings
    .filter((l) => l.id !== wholeId && !wholes.has(l.id))
    .map((l) => ({ l, near: nearness(whole, l) }))
    .sort((a, b) => a.near - b.near);
  const shown = others.filter(({ l }) => fold(`${l.title} ${l.address}`).includes(fold(find)));
  const chosen = others.map((o) => o.l).filter((l) => needs[l.id] !== undefined);
  const key = keyOf(wholeId, needs);
  const before = saved
    ? keyOf(saved.whole.id, Object.fromEntries(saved.parts.map((p) => [p.id, p.needs])))
    : null;
  const ready = whole !== undefined && chosen.length > 0;
  const answer = preview?.key === key ? preview.is : null;

  /** Asks the calendar about what is chosen now, once the clicking stops. */
  const ask = (id: string, n: Needs) => {
    clearTimeout(timer.current);
    setProblem(null);
    const parts = Object.entries(n).map(([partId, needed]) => ({ partId, needs: needed }));
    if (!id || parts.length === 0) return;
    timer.current = setTimeout(() => {
      look(async () => {
        try {
          const is = await previewCombinedAction({ wholeId: id, parts });
          setPreview({ key: keyOf(id, n), is });
        } catch {
          setProblem(t("failed"));
        }
      });
    }, 250);
  };
  const choose = (next: Needs) => {
    setNeeds(next);
    ask(wholeId, next);
  };
  const toggle = (l: ListingChoice) =>
    choose(
      needs[l.id] === undefined
        ? { ...needs, [l.id]: 1 }
        : Object.fromEntries(Object.entries(needs).filter(([id]) => id !== l.id)),
    );
  const keep = () => {
    if (!ready) return setProblem(t("problems.nothing"));
    setProblem(null);
    save(async () => {
      try {
        const r = (await saveCombinedAction({
          wholeId,
          parts: chosen.map((l) => ({ partId: l.id, needs: needs[l.id]! })),
        })) as Awaited<ReturnType<typeof saveCombinedAction>> | undefined;
        if (r && !r.ok) setProblem(words(r.code.replace("combine_", "")));
      } catch {
        setProblem(t("failed"));
      }
    });
  };
  const words = (code: string) =>
    t.has(`problems.${code as "nested"}`) ? t(`problems.${code as "nested"}`) : t("failed");
  const wrong = problem ?? (answer?.problem ? words(answer.problem) : null);
  const list = new Intl.ListFormat(locale, { type: "conjunction" });

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
      <Card className="flex flex-col gap-6">
        {saved ? null : (
          <Select
            label={t("whole")}
            description={t("wholeHint")}
            value={wholeId}
            onChange={(v) => {
              const rest = Object.fromEntries(Object.entries(needs).filter(([id]) => id !== v));
              setWholeId(v);
              setNeeds(rest);
              ask(v, rest);
            }}
            placeholder={t("pick")}
            options={view.listings
              .filter((l) => !wholes.has(l.id) && !inUse.has(l.id))
              .map((l) => ({ value: l.id, label: l.title }))}
            testId="whole"
          />
        )}
        <fieldset className="flex min-w-0 flex-col gap-3">
          <legend className="text-sm font-semibold">{t("parts")}</legend>
          <p className="text-sm text-muted">{t("partsHint")}</p>
          {others.length >= SEARCH_FROM ? (
            <Input
              type="search"
              value={find}
              onChange={(e) => setFind(e.target.value)}
              placeholder={t("search")}
              aria-label={t("search")}
              className="max-w-sm"
            />
          ) : null}
          {others.length === 0 ? <p className="text-sm">{t("noOthers")}</p> : null}
          {others.length > 0 && shown.length === 0 ? (
            <p className="text-sm">{t("noMatch")}</p>
          ) : null}
          <ul className="flex flex-col divide-y divide-border">
            {shown.map(({ l, near }) => (
              <li key={l.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-2.5">
                <label className="flex min-w-0 flex-1 basis-60 cursor-pointer items-start gap-3 text-sm">
                  <input
                    type="checkbox"
                    checked={needs[l.id] !== undefined}
                    onChange={() => toggle(l)}
                    className="mt-0.5 h-4.5 w-4.5 shrink-0 rounded-md border-border accent-accent"
                    data-testid="part"
                    data-listing={l.id}
                  />
                  <span className="min-w-0">
                    <span className="block truncate font-medium">
                      <bdi>{l.title}</bdi>
                    </span>
                    <span className="block text-muted">
                      {t("sleeps", { n: l.sleeps })}
                      {near < 2 ? (
                        ` · ${t(near === 0 ? "sameHouse" : "sameAddress")}`
                      ) : l.city ? (
                        <>
                          {" · "}
                          <bdi>{l.city}</bdi>
                        </>
                      ) : null}
                    </span>
                  </span>
                </label>
                {needs[l.id] !== undefined && l.rooms > 1 ? (
                  <span className="flex items-center gap-2 text-sm">
                    <Select
                      size="sm"
                      value={String(needs[l.id])}
                      onChange={(v) => choose({ ...needs, [l.id]: Number(v) })}
                      options={Array.from({ length: l.rooms }, (_, i) => ({
                        value: String(i + 1),
                        label: String(i + 1),
                      }))}
                      aria-label={t("rooms", { title: l.title })}
                      className="w-20"
                      testId="needs"
                    />
                    <span className="text-muted">{t("of", { rooms: l.rooms })}</span>
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </fieldset>
      </Card>

      <Card className="flex flex-col gap-4 lg:sticky lg:top-20">
        <HousePlan
          whole={whole ? { title: whole.title, line: t("sleeps", { n: whole.sleeps }) } : null}
          parts={chosen.map((l) => ({
            id: l.id,
            title: l.title,
            weight: l.sleeps * needs[l.id]!,
            line:
              l.rooms > 1
                ? t("takes", { n: needs[l.id]!, rooms: l.rooms })
                : t("sleeps", { n: l.sleeps }),
          }))}
          empty={{ whole: t("whole"), parts: t("parts") }}
        />
        {ready ? (
          <p className="text-sm">
            {chosen.length === 1
              ? t("ruleOne")
              : t("rule", { whole: whole.title, parts: list.format(chosen.map((l) => l.title)) })}
          </p>
        ) : null}
        <section className="flex flex-col gap-2 border-t border-border pt-4 text-sm">
          <h2 className="font-bold">{t("preview.title")}</h2>
          <div aria-live="polite" className="flex flex-col gap-2" data-testid="combined-preview">
            {!ready ? (
              <p className="text-muted">{t("preview.start")}</p>
            ) : key === before ? (
              <p className="text-muted">{t("preview.nothing")}</p>
            ) : answer && !answer.problem ? (
              <Changes p={answer} />
            ) : answer || problem ? null : (
              <p className="text-muted">{t("preview.looking")}</p>
            )}
          </div>
          <p className="text-muted">{t("preview.prices")}</p>
        </section>
        {wrong ? <FieldError>{wrong}</FieldError> : null}
        <Button
          onClick={keep}
          disabled={saving || looking || !ready || key === before || Boolean(answer?.problem)}
          data-testid="save-combined"
        >
          {saving
            ? t("saving")
            : answer && answer.clashes.length > 0
              ? t("saveClashes")
              : t(saved ? "saveChange" : "save")}
        </Button>
      </Card>
    </div>
  );
}

const SPANS = 3;

/** "3–7 Jan · 10–12 Jan and 4 more": enough to see that it is right. */
function Nights({ spans }: { spans: readonly Span[] }) {
  const t = useTranslations("combined.preview");
  const locale = useLocale();
  return (
    <span className="block text-muted">
      {spans.slice(0, SPANS).map((s, i) => (
        <Fragment key={s.from}>
          {i > 0 ? " · " : null}
          <bdi className="whitespace-nowrap">{nightRange(s.from, s.to, locale)}</bdi>
        </Fragment>
      ))}
      {spans.length > SPANS ? ` ${t("more", { n: spans.length - SPANS })}` : null}
    </span>
  );
}
const count = (spans: readonly Span[]) =>
  spans.reduce((n, s) => n + (Date.parse(s.to) - Date.parse(s.from)) / 86_400_000 + 1, 0);

function Changes({ p }: { p: CombinedPreview }) {
  const t = useTranslations("combined.preview");
  const locale = useLocale();
  if (p.changes.length === 0 && p.clashes.length === 0)
    return <p data-testid="no-change">{t("nothing")}</p>;
  return (
    <>
      {p.clashes.length > 0 ? (
        <Alert
          tone="warning"
          live={false}
          title={t("clashes", { n: p.clashes.length })}
          data-testid="combined-clashes"
        >
          <ul className="flex flex-col gap-0.5">
            {p.clashes.slice(0, 5).map((c) => (
              <li key={`${c.title}-${c.from}`}>
                {t("clash", { title: c.title, stay: stay(c.from, c.to, locale), n: c.stays })}
              </li>
            ))}
          </ul>
          <p className="mt-1">{t("clashesHint")}</p>
        </Alert>
      ) : null}
      <ul className="flex flex-col gap-2">
        {p.changes.flatMap((c) =>
          (["closes", "opens"] as const)
            .filter((k) => c[k].length > 0)
            .map((k) => (
              <li key={`${c.listingId}-${k}`} data-testid={`preview-${k}`}>
                <span className={cn("font-medium", k === "closes" && "text-foreground")}>
                  {t(k, { title: c.title, n: count(c[k]) })}
                </span>
                <Nights spans={c[k]} />
              </li>
            )),
        )}
      </ul>
    </>
  );
}
