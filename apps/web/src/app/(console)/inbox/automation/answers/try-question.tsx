"use client";

import { useState, useTransition } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { PropertyAnswerSettings } from "@pms/db";
import type { AskerKind, TriedAnswer } from "@pms/jobs";
import { GuestReads, GuestSaid } from "@/components/automatic/bubbles";
import { Button, Card, FieldError, Label, Select, Textarea } from "@/components/ui";
import { gapWords, whyWords } from "@/lib/auto-answers";
import { clock, dateThere, moment } from "@/lib/format";
import { tryAnswerAction } from "./answers.actions";
import { WriteIt } from "./written-nowhere";

const ASKERS: readonly AskerKind[] = ["asking", "coming", "there"];
const EXAMPLES = ["wifi", "iron", "early"] as const;
interface Tried {
  text: string;
  propertyId: string;
  answer: TriedAnswer;
}

/** A question somebody makes up, answered as a guest's would be (ANS-12). Nothing is sent. */
export function TryQuestion({
  places,
  doors,
}: {
  places: PropertyAnswerSettings[];
  doors: boolean;
}) {
  const t = useTranslations("answersPage.try");
  const [propertyId, setPlace] = useState(places[0]!.id);
  const [asker, setAsker] = useState<AskerKind>("there");
  const [text, setText] = useState("");
  const [tried, setTried] = useState<Tried | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, start] = useTransition();
  const run = (question: string, who: AskerKind) =>
    start(async () => {
      const answer = await tryAnswerAction({ propertyId, text: question, asker: who }).catch(
        () => null,
      );
      setFailed(answer === null);
      if (answer) setTried({ text: question, propertyId, answer });
    });
  const example = (key: (typeof EXAMPLES)[number]) => {
    const question = t(`example.${key}`);
    // whoever is there already comes no earlier
    const who = key === "early" ? "coming" : asker;
    setText(question);
    setAsker(who);
    run(question, who);
  };
  const place = places.find((p) => p.id === tried?.propertyId);
  return (
    <Card title={t("title")} description={t("lead")} data-testid="try-question">
      <form
        className="flex flex-col gap-3.5"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) run(text, asker);
        }}
      >
        {places.length > 1 ? (
          <Select
            label={t("place")}
            value={propertyId}
            onChange={setPlace}
            options={places.map((p) => ({ value: p.id, label: p.title }))}
            testId="try-place"
          />
        ) : null}
        <Select
          label={t("who")}
          value={asker}
          onChange={(v) => setAsker(ASKERS.find((a) => a === v) ?? "there")}
          options={ASKERS.map((a) => ({ value: a, label: t(`askers.${a}`) }))}
          testId="try-asker"
        />
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="try-text">{t("text")}</Label>
          <Textarea
            id="try-text"
            rows={3}
            maxLength={2_000}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={t("placeholder")}
            dir="auto"
            data-testid="try-text"
          />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" disabled={busy || !text.trim()} data-testid="try-run">
            {t("run")}
          </Button>
          {failed ? <FieldError>{t("failed")}</FieldError> : null}
        </div>
      </form>
      {tried ? null : (
        <div className="mt-4 flex flex-col items-start gap-2">
          <p className="text-xs text-muted">{t("examples")}</p>
          {EXAMPLES.map((k) => (
            <button
              key={k}
              type="button"
              disabled={busy}
              onClick={() => example(k)}
              className="rounded-2xl rounded-ss-sm bg-background px-3.5 py-2 text-start text-sm hover:bg-default pointer-coarse:min-h-11"
              data-testid={`try-${k}`}
            >
              {t(`example.${k}`)}
            </button>
          ))}
        </div>
      )}
      <div aria-live="polite">
        {tried && place ? <Result tried={tried} place={place} doors={doors} /> : null}
      </div>
    </Card>
  );
}

function Result({
  tried: { text, answer: a },
  place,
  doors,
}: {
  tried: Tried;
  place: PropertyAnswerSettings;
  doors: boolean;
}) {
  const t = useTranslations("answersPage.try");
  const tr = useTranslations("replies");
  const locale = useLocale();
  const goes = a.goesAt;
  const today =
    goes && dateThere(goes, a.timezone) === dateThere(new Date().toISOString(), a.timezone);
  const outcome = a.closed ? "closed" : goes ? "goes" : "left";
  return (
    <div
      className="mt-5 flex flex-col gap-3 border-t border-border pt-4 text-sm"
      data-testid="try-result"
      data-outcome={outcome}
    >
      <GuestSaid text={text} />
      <p className="font-semibold">
        {goes && place.autoAnswer.on
          ? t("goes", {
              time: today ? clock(goes, a.timezone, locale) : moment(goes, locale, a.timezone),
            })
          : t(outcome === "goes" ? "would" : outcome)}
      </p>
      {a.reasons.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {a.reasons.map((r) => (
            <li key={r.why}>{whyWords(tr, r, locale, a.unsure)}</li>
          ))}
        </ul>
      ) : null}
      {a.nowhere.map((gap) => (
        <div key={JSON.stringify(gap)} className="flex flex-col gap-0.5">
          <span className="first-letter:uppercase">{gapWords(tr, gap, locale)}</span>
          <WriteIt gap={gap} places={[place]} doors={doors} />
        </div>
      ))}
      {a.answer && !a.closed ? (
        <>
          {goes ? null : <p className="text-xs text-muted">{t("ready")}</p>}
          <GuestReads text={a.answer} meaning={a.meaning} />
        </>
      ) : null}
    </div>
  );
}
