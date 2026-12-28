"use client";

import { useState, useTransition } from "react";
import { useLocale, useTranslations } from "next-intl";
import { answersAGuest } from "@pms/core";
import type { Trial } from "@pms/jobs";
import { Dotted } from "@/components/dotted";
import Link from "@/components/link";
import { Button, Card, FieldError } from "@/components/ui";
import { fillHref, lackWords } from "@/components/automatic/words";
import { languageName, listed, moment } from "@/lib/format";
import type { DraftInput } from "@/server/automatic";
import { tryDraftAction } from "./automation.actions";

/** What the message would have done with the guests of the last weeks (AUTO-5). */
export function TrialCard({ id, draft }: { id: string | null; draft: DraftInput }) {
  const t = useTranslations("automatic.trial");
  const [busy, start] = useTransition();
  const [failed, setFailed] = useState(false);
  const [found, setFound] = useState<{ of: string; trial: Trial | null } | null>(null);
  const now = JSON.stringify(draft);
  const run = () =>
    start(async () => {
      try {
        const trial = await tryDraftAction({ id, draft });
        setFailed(false);
        setFound({ of: now, trial });
      } catch {
        setFailed(true);
      }
    });
  const asked = answersAGuest(draft.trigger);
  return (
    <Card
      title={t("title")}
      description={t(asked ? "asked" : "lead")}
      className="flex flex-col gap-4"
      data-testid="trial"
    >
      {found?.trial && !asked ? <Outcome trial={found.trial} old={found.of !== now} /> : null}
      {asked ? null : (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="secondary"
            size="sm"
            onClick={run}
            disabled={busy}
            data-testid="trial-run"
          >
            {t(found ? "again" : "run")}
          </Button>
          {failed ? <FieldError>{t("failed")}</FieldError> : null}
        </div>
      )}
    </Card>
  );
}

function Outcome({ trial, old }: { trial: Trial; old: boolean }) {
  const t = useTranslations("automatic.trial");
  const ta = useTranslations("automatic");
  const locale = useLocale();
  const some = trial.languages.length > 1 || trial.languages.some((l) => !l.written);
  return (
    <div className="flex flex-col gap-3 text-sm" aria-live="polite" data-testid="trial-result">
      {old ? <p className="text-xs text-warning-soft-foreground">{t("old")}</p> : null}
      <p>
        <strong className="font-semibold">{t("got", { n: trial.guests })}</strong>{" "}
        {trial.guests === 0
          ? null
          : trial.complete === trial.guests
            ? t("complete")
            : t("completeOf", { n: trial.complete, read: trial.read })}
      </p>
      {trial.missing.length > 0 ? (
        <ul className="flex flex-col gap-1.5">
          {trial.missing.map((m) => {
            const place = m.places[0];
            const href = place
              ? fillHref(m.field, { propertyId: place.id, bookingId: null })
              : null;
            return (
              <li key={m.field} className="text-warning-soft-foreground">
                {t("missing", { n: m.guests, field: lackWords(ta, [m.field], locale) })}{" "}
                <span className="text-muted">
                  (
                  {listed(
                    m.places.slice(0, 3).map((p) => p.title),
                    locale,
                  )}
                  {m.places.length > 3 ? " …" : ""})
                </span>{" "}
                {href ? (
                  <Link href={href} className="font-semibold underline">
                    {ta("fill")}
                  </Link>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {trial.without.length > 0 ? (
        <div>
          <h3 className="mb-1 font-sans text-xs font-semibold text-muted">{t("without")}</h3>
          <ul className="flex flex-col gap-1">
            {trial.without.map((w) => (
              <li key={w.why} className="flex justify-between gap-3">
                <span>{ta(`why.${w.why}`)}</span>
                <span className="tabular-nums text-muted">{w.guests}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {some ? (
        <div>
          <h3 className="mb-1 font-sans text-xs font-semibold text-muted">{t("languages")}</h3>
          <ul className="flex flex-wrap gap-x-4 gap-y-1">
            {trial.languages.map((l) => (
              <li key={l.language}>
                {languageName(l.language, locale)}{" "}
                <span className="tabular-nums text-muted">{l.guests}</span>
                {l.written ? null : (
                  <span className="text-xs text-warning-soft-foreground"> {t("notWritten")}</span>
                )}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div>
        <h3 className="mb-1 font-sans text-xs font-semibold text-muted">{t("next")}</h3>
        {trial.next.length === 0 ? <p className="text-muted">{t("nobody")}</p> : null}
        <ul className="flex flex-col gap-1">
          {trial.next.map((g) => (
            <li key={g.bookingId}>
              <Dotted
                parts={[
                  g.name ?? ta("look.noName"),
                  g.propertyTitle,
                  moment(new Date(g.atMs).toISOString(), locale, g.timezone),
                ]}
              />
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
