"use client";

import { useState, useTransition } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { GuideSectionKind } from "@pms/core";
import { AutopilotIcon, DraftBubble } from "@/components/autopilot-bubbles";
import { readingText, reasonTexts, sourcesText, writeHref } from "@/components/autopilot-text";
import Link from "@/components/link";
import { Alert, announce, Button, Card, cn, Label, Select, Textarea } from "@/components/ui";
import type { TryResult } from "@/server/autopilot";
import { tryAutopilotAction } from "./autopilot.actions";

/**
 * A message of the host's own, read and answered while they watch (spec 09 §9.11, AP-3): each
 * sentence with what it was taken for, so a wrong answer can be traced to a word.
 */
export function TryIt({
  listings,
  guideLocale,
}: {
  /** `early`: this listing offers an early check-in. */
  listings: { id: string; title: string; early: boolean }[];
  guideLocale: string;
}) {
  const t = useTranslations("autopilot");
  const [propertyId, setPropertyId] = useState(listings[0]?.id ?? "");
  const [moment, setMoment] = useState<"before" | "during">("during");
  const [text, setText] = useState("");
  const [shown, setShown] = useState<{ propertyId: string; result: TryResult } | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, start] = useTransition();

  const run = (message: string, when = moment) => {
    if (message.trim() === "") return;
    start(async () => {
      const result = await tryAutopilotAction({ propertyId, text: message, moment: when }).catch(
        () => null,
      );
      setFailed(result === null);
      setShown(result ? { propertyId, result } : null);
      announce(result ? t(verdict(result)) : t("failed"));
    });
  };
  const early = listings.find((l) => l.id === propertyId)?.early === true;
  const example = (key: "ex1" | "ex2" | "ex3" | "ex4") => {
    const message = t(`try.${key}`);
    // only somebody who is not there yet asks to come earlier
    const when = key === "ex4" ? "before" : moment;
    setText(message);
    setMoment(when);
    run(message, when);
  };

  return (
    <Card title={t("try.title")} description={t("try.sub")} data-testid="try-autopilot">
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          run(text);
        }}
      >
        <div className="flex flex-wrap gap-3">
          {listings.length > 1 ? (
            <Select
              label={t("try.listing")}
              value={propertyId}
              onChange={setPropertyId}
              className="min-w-40 flex-1 basis-40"
            >
              {listings.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.title}
                </option>
              ))}
            </Select>
          ) : null}
          <Select
            label={t("try.moment")}
            value={moment}
            onChange={(v) => setMoment(v === "before" ? "before" : "during")}
            className="min-w-40 flex-1 basis-40"
          >
            <option value="during">{t("try.during")}</option>
            <option value="before">{t("try.before")}</option>
          </Select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="try-message">{t("try.message")}</Label>
          <Textarea
            id="try-message"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey)) return;
              e.preventDefault();
              run(text);
            }}
            rows={3}
            maxLength={2000}
            placeholder={t("try.placeholder")}
            data-testid="try-message"
          />
        </div>
        <div>
          <Button type="submit" disabled={busy} aria-busy={busy || undefined} data-testid="try-run">
            {busy ? t("try.running") : t("try.run")}
          </Button>
        </div>
      </form>
      {shown ? null : (
        <div className="mt-4 flex flex-col items-start gap-2">
          <p className="text-xs text-muted">{t("try.examples")}</p>
          {(early ? (["ex1", "ex4", "ex2", "ex3"] as const) : (["ex1", "ex2", "ex3"] as const)).map(
            (k) => (
              <button
                key={k}
                type="button"
                disabled={busy}
                onClick={() => example(k)}
                className="rounded-2xl rounded-bl-sm bg-background px-3.5 py-2 text-start text-sm hover:bg-default pointer-coarse:min-h-11"
              >
                {t(`try.${k}`)}
              </button>
            ),
          )}
        </div>
      )}
      {failed ? <Alert className="mt-4">{t("failed")}</Alert> : null}
      {shown ? (
        <Verdict r={shown.result} propertyId={shown.propertyId} guideLocale={guideLocale} />
      ) : null}
    </Card>
  );
}

const verdict = (r: TryResult) =>
  r.action === "close"
    ? ("try.wouldClose" as const)
    : r.send
      ? ("try.wouldSend" as const)
      : ("try.wouldHold" as const);

function Verdict({
  r,
  propertyId,
  guideLocale,
}: {
  r: TryResult;
  propertyId: string;
  guideLocale: string;
}) {
  const t = useTranslations("autopilot");
  const tg = useTranslations("guides");
  const locale = useLocale();
  const section = (kind: GuideSectionKind): string => tg(`sections.${kind}`);
  const code = r.parts.some((p) => p.source === "code");
  const [gap] = r.reasons.flatMap((x) => (x.kind === "not_written" ? [x] : []));
  return (
    <div
      className="mt-5 flex flex-col gap-3 border-t border-border pt-4"
      data-testid="try-result"
      data-send={r.send ? "1" : "0"}
    >
      <p className="flex items-start gap-2 text-sm font-bold">
        <AutopilotIcon
          name={r.action === "close" ? "done" : r.send ? "send" : "person"}
          className={cn("mt-px", r.send || r.action === "close" ? "text-accent" : "text-muted")}
        />
        {t(verdict(r))}
      </p>
      {r.reasons.length > 0 ? (
        <ul className="flex flex-col gap-1 text-sm">
          {reasonTexts(r.reasons, t, locale).map((text) => (
            <li key={text}>{text}</li>
          ))}
        </ul>
      ) : null}
      {gap ? (
        <Link
          href={writeHref(propertyId, gap.topic, guideLocale)}
          className="self-start text-sm font-semibold text-accent hover:underline"
        >
          {t("thread.writeGuide")}
        </Link>
      ) : null}
      {r.acknowledgement ? (
        <>
          <p className="text-xs text-muted">{t("try.firstTells")}</p>
          <DraftBubble>{r.acknowledgement}</DraftBubble>
        </>
      ) : null}
      {r.issue ? (
        <p className="text-sm">
          {t("try.issue", { category: t(`categories.${r.issue.category}`) })}
        </p>
      ) : null}
      {r.draft ? (
        <>
          {r.send ? null : <p className="text-xs text-muted">{t("try.partial")}</p>}
          <DraftBubble testId="try-draft">{r.draft}</DraftBubble>
          <p className="self-end text-end text-xs text-muted">
            {t("thread.from", { sources: sourcesText(r.parts, t, section, locale) })}
          </p>
        </>
      ) : null}
      {code ? <p className="text-xs text-muted">{t("try.code")}</p> : null}
      <div>
        <h3 className="text-xs font-semibold text-muted">{t("try.how")}</h3>
        <dl className="mt-1.5 flex flex-col divide-y divide-border text-sm">
          {r.readings.map((x, i) => (
            <div key={i} className="flex flex-wrap justify-between gap-x-4 gap-y-0.5 py-1.5">
              <dt className="min-w-0">
                <bdi>{x.text}</bdi>
              </dt>
              <dd
                className={cn(
                  "text-end",
                  x.kind === "talk"
                    ? "text-muted"
                    : x.kind === "ask"
                      ? "font-semibold text-accent"
                      : "font-semibold",
                )}
              >
                {readingText(x, t, locale)}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}
