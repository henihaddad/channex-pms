"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Dotted } from "@/components/dotted";
import Link from "@/components/link";
import { Button, LinkButton, Select } from "@/components/ui";
import { day, listed, commas } from "@/lib/format";
import type { CleanersNeed, CleanView } from "@/server/today";
import { giveCleansAction, takeCleansBackAction } from "@/app/(console)/today.actions";
import { skipCleanAction, unskipCleanAction } from "@/app/(console)/operations/operations.actions";
import type { Outcome } from "./fixes";
import { NeedRow } from "./need-row";
import { WhoSaidNo } from "./said-no";

/** The last choice for a clean: nobody has to do it. */
const SKIP = "skip";

/** Who takes which clean: what was suggested, unless somebody chose otherwise. */
type Chosen = Readonly<Record<string, string | null>>;
const cleanerOf = (c: CleanView, chosen: Chosen): string | null =>
  c.taskId in chosen ? chosen[c.taskId]! : c.cleanerId;

/** The cleans nobody has, who would take which, and giving them out (spec 08 OPS-9). */
export function useCleans(need: CleanersNeed | null) {
  const t = useTranslations("today.cleaners");
  const locale = useLocale();
  const [chosen, setChosen] = useState<Chosen>({});
  const cleans = need?.cleans ?? [];
  const names = new Map(need?.people.map((p) => [p.id, p.name]) ?? []);
  const picks = cleans.flatMap((c) => {
    const cleanerId = cleanerOf(c, chosen);
    return cleanerId === null ? [] : [{ taskId: c.taskId, cleanerId }];
  });
  const share = [...new Set(picks.map((p) => p.cleanerId))]
    .map((id) => ({ name: names.get(id) ?? "", n: picks.filter((p) => p.cleanerId === id).length }))
    .sort((a, b) => b.n - a.n);
  const assign = async (): Promise<Outcome> => {
    const r = await giveCleansAction(picks);
    setChosen({});
    const given = [...new Set(r.given.map((g) => names.get(g.cleanerId) ?? ""))];
    return {
      text: t("done", { n: r.given.length, names: listed(given, locale) }),
      note: r.gone > 0 ? t("gone", { n: r.gone }) : undefined,
      undo:
        r.given.length > 0
          ? async () => {
              const kept = r.given.length - (await takeCleansBackAction(r.given));
              return kept > 0 ? t("kept", { n: kept }) : undefined;
            }
          : undefined,
    };
  };
  /** Nobody has to clean there: the owner does it, or nobody slept in the room. */
  const skip = (c: CleanView) => async (): Promise<Outcome> => {
    const late = await skipCleanAction(c.taskId);
    return late
      ? { text: late.error }
      : {
          text: t("skipped", { place: c.place, day: day(c.date, locale) }),
          undo: async () => (await unskipCleanAction(c.taskId))?.error,
        };
  };
  return {
    need,
    picks,
    share,
    chosen,
    choose: (taskId: string, cleanerId: string | null) =>
      setChosen((was) => ({ ...was, [taskId]: cleanerId })),
    assign,
    skip,
  };
}
export type Cleans = ReturnType<typeof useCleans>;

/** "19 cleans this week have nobody": who we would ask, one press to ask them all. */
export function CleansRow({
  cleans: { need, picks, share, chosen, choose },
  canAssign,
  onAssign,
  onSkip,
  open,
  onToggle,
  busy,
  error,
}: {
  cleans: Cleans;
  /** Somebody who may look but not assign is sent to the cleaning board. */
  canAssign: boolean;
  onAssign: () => void;
  onSkip: (c: CleanView) => void;
  open: boolean;
  onToggle: () => void;
  /** Whether this very fix is running, another one is, or none. */
  busy: "this" | "other" | null;
  error?: string | null;
}) {
  const t = useTranslations("today");
  const locale = useLocale();
  if (!need || need.cleans.length === 0) return null;
  const sameDay = need.cleans.filter((c) => c.sameDay).length;
  const only = need.cleans.length === 1 ? need.cleans[0]! : null;
  const unsure = need.cleans.filter((c) => c.nobody !== null && !(c.taskId in chosen)).length;
  return (
    <NeedRow
      id="cleaners"
      tone={sameDay > 0 ? "warning" : "default"}
      title={t("cleaners.title", { n: need.cleans.length })}
      sub={
        <Dotted
          parts={[
            only ? `${only.place}, ${day(only.date, locale)}` : null,
            sameDay > 0 ? t("cleaners.sameDay", { n: sameDay }) : null,
            share.length > 0
              ? t("cleaners.suggested", {
                  who: commas(
                    share.map((s) => (only ? s.name : `${s.name} ${String(s.n)}`)),
                    locale,
                  ),
                })
              : need.cleaners
                ? null
                : t("cleaners.noCrew"),
            need.cleaners && unsure > 0 ? t("cleaners.unsure", { n: unsure }) : null,
          ]}
        />
      }
      error={error}
      open={open}
      {...(canAssign ? { onToggle } : {})}
      actions={
        !canAssign ? (
          <LinkButton href="/operations" size="sm">
            {t("cleaners.board")}
          </LinkButton>
        ) : picks.length > 0 ? (
          open ? null : (
            <Button
              size="sm"
              disabled={busy !== null}
              onClick={onAssign}
              data-testid="assign-cleans"
            >
              {busy === "this" ? t("working") : t("cleaners.assign", { n: picks.length })}
            </Button>
          )
        ) : need.cleaners ? null : (
          <LinkButton href="/operations/crews" size="sm">
            {t("cleaners.addPeople")}
          </LinkButton>
        )
      }
    >
      <CleanersPanel
        need={need}
        chosen={chosen}
        onChoose={choose}
        onAssign={onAssign}
        onSkip={onSkip}
        busy={busy !== null}
      />
    </NeedRow>
  );
}

/** Every clean of the week that has nobody, day by day, with the person we would ask and why. */
function CleanersPanel({
  need,
  chosen,
  onChoose,
  onAssign,
  onSkip,
  busy,
}: {
  need: CleanersNeed;
  chosen: Chosen;
  onChoose: (taskId: string, cleanerId: string | null) => void;
  onAssign: () => void;
  onSkip: (c: CleanView) => void;
  busy: boolean;
}) {
  const t = useTranslations("today");
  const locale = useLocale();
  const days = [...new Set(need.cleans.map((c) => c.date))];
  const picked = need.cleans.filter((c) => cleanerOf(c, chosen) !== null).length;
  const why = (c: CleanView): { text: string; warn: boolean } => {
    const who = cleanerOf(c, chosen);
    if (who === null) {
      if (!need.cleaners || !c.nobody || c.taskId in chosen) return { text: "", warn: false };
      const town = c.town ?? c.place;
      const reason = { far: "far", no: "no", full: "none" } as const;
      return { text: t(`cleaners.reason.${reason[c.nobody]}`, { town }), warn: true };
    }
    if (c.declined.some((n) => n.by === who))
      return { text: t("cleaners.reason.said"), warn: true };
    if (who === c.cleanerId && c.reason)
      return { text: t(`cleaners.reason.${c.reason}`), warn: false };
    return need.cleaners && !c.fits.includes(who) && who !== need.me
      ? { text: t("cleaners.reason.full"), warn: true }
      : { text: t("cleaners.reason.yours"), warn: false };
  };
  return (
    <div className="flex flex-col gap-4">
      {days.map((d) => (
        <section key={d} aria-label={day(d, locale)}>
          <h4 className="text-xs font-semibold text-muted">{day(d, locale)}</h4>
          <ul className="mt-1.5 flex flex-col gap-3">
            {need.cleans
              .filter((c) => c.date === d)
              .map((c) => {
                const reason = why(c);
                return (
                  <li
                    key={c.taskId}
                    className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5"
                    data-testid="clean"
                  >
                    <div className="min-w-0 flex-[1_1_13rem]">
                      <p className="text-sm font-semibold">
                        <bdi>{c.place}</bdi>
                      </p>
                      <p className="text-[12.5px] text-muted">
                        <Dotted
                          parts={[
                            c.to
                              ? t("cleaners.window", { from: c.from, to: c.to })
                              : t("cleaners.after", { from: c.from }),
                            c.sameDay ? t("cleaners.arrives") : null,
                          ]}
                        />
                      </p>
                      <WhoSaidNo said={c.declined} />
                    </div>
                    <div className="w-full sm:w-56">
                      <Select
                        size="sm"
                        value={cleanerOf(c, chosen) ?? ""}
                        onChange={(v) =>
                          v === SKIP ? onSkip(c) : onChoose(c.taskId, v === "" ? null : v)
                        }
                        disabled={busy}
                        aria-label={t("cleaners.who", { place: c.place, day: day(d, locale) })}
                        testId="clean-who"
                      >
                        <option value="">{t("cleaners.nobody")}</option>
                        {need.people.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.id === need.me ? t("you", { name: p.name }) : p.name}
                          </option>
                        ))}
                        <option value={SKIP}>{t("cleaners.skip")}</option>
                      </Select>
                      {reason.text ? (
                        <p
                          className={
                            reason.warn
                              ? "mt-1 text-xs font-medium text-warning"
                              : "mt-1 text-xs text-muted"
                          }
                        >
                          {reason.text}
                        </p>
                      ) : null}
                    </div>
                  </li>
                );
              })}
          </ul>
        </section>
      ))}
      <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-2">
        {need.cleaners && !need.regular ? (
          <p className="me-auto text-xs text-muted">
            {t.rich("cleaners.always", {
              link: (chunks) => (
                <Link
                  href="/operations/crews#habits"
                  className="font-semibold text-accent underline underline-offset-2"
                >
                  {chunks}
                </Link>
              ),
            })}
          </p>
        ) : null}
        <Button
          size="sm"
          onClick={onAssign}
          disabled={busy || picked === 0}
          data-testid="assign-chosen"
        >
          {busy ? t("working") : t("cleaners.assign", { n: picked })}
        </Button>
      </div>
    </div>
  );
}
