"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { BOOKING_RULE_LIMITS as MAX, type BookingRules } from "@pms/core";
import { saveRulesAction } from "@/app/(console)/calendar/rules/rules.actions";
import { Row } from "@/components/fees/fields";
import Link from "@/components/link";
import { Alert, Button, Dialog, Select } from "@/components/ui";
import { RulesPreview } from "./preview";
import { SpreadRules } from "./spread";
import type { RulePlace, RulesAnswer, RulesChange } from "./types";
import { hourText, sameRules } from "./words";

const NOTICE_DAYS = [0, 1, 2, 3, 4, 5, 6, 7, 10, 14, 21, 30, 60, MAX.noticeDays];
const HOURS = Array.from({ length: 18 }, (_, i) => i + 6);
const MONTHS = [1, 2, 3, 4, 6, 9, 12, 15, 18, MAX.windowMonths];
const GAPS = Array.from({ length: MAX.gapNights + 1 }, (_, i) => i);
const RELEASE_DAYS = [0, 1, 2, 3, 5, 7, 14, 21, 30, 60, 90];
/** The choice that stands for "no limit" in a list of numbers. */
const NONE = "none";

/** The usual choices plus a stored one that is none of them: opening the panel changes nothing. */
const withStored = (usual: readonly number[], stored: number | null): number[] =>
  stored === null || usual.includes(stored) ? [...usual] : [...usual, stored].sort((a, b) => a - b);

/** How guests can book one place, with the next weeks of its calendar beside every choice. */
export function RulesEditor({
  place,
  places,
  can,
  start: resumed,
  onClose,
  onSaved,
}: {
  place: RulePlace;
  places: RulePlace[];
  can: { change: boolean };
  /** What was chosen and not saved, when the panel is opened again. */
  start: BookingRules | null;
  onClose: (unsaved: BookingRules | null) => void;
  onSaved: (answer: Extract<RulesAnswer, { ok: true }>) => void;
}) {
  const t = useTranslations("rulesPage");
  const tc = useTranslations("perPlace");
  const [rules, setRules] = useState<BookingRules>(resumed ?? place.rules);
  const [failed, setFailed] = useState(false);
  const [spreading, setSpreading] = useState(false);
  const [pending, start] = useTransition();
  const dirty = !sameRules(rules, place.rules);
  const others = places.filter((p) => p.propertyId !== place.propertyId);
  const change = (part: Partial<BookingRules>) => {
    setFailed(false);
    setRules((r) => ({ ...r, ...part }));
  };
  const mine: RulesChange = { propertyId: place.propertyId, rules };
  const send = (changes: RulesChange[]) =>
    start(async () => {
      const r = await saveRulesAction(changes).catch((): RulesAnswer => ({ ok: false }));
      if (r.ok) onSaved(r);
      else setFailed(true);
    });
  const numbers = (list: number[], label: (n: number) => string) =>
    list.map((n) => ({ value: String(n), label: label(n) }));
  const orNull = (v: string): number | null => (v === NONE ? null : Number(v));
  // one room of each type always stays with the channels, and a single home has no second one
  const keepable = Math.min(MAX.keepRooms, Math.max(place.rooms - 1, place.rules.keepRooms));

  return (
    <>
      <Dialog
        open={!spreading}
        onClose={() => {
          if (!spreading) onClose(dirty ? rules : null);
        }}
        title={<bdi>{place.name}</bdi>}
        description={t("editorLead")}
        placement="side"
        className="w-[min(62rem,100vw)]"
        testId="rules-editor"
        footer={
          can.change ? (
            <>
              {others.length > 0 ? (
                <Button
                  variant="secondary"
                  className="me-auto"
                  disabled={pending}
                  onClick={() => setSpreading(true)}
                  data-testid="spread-open"
                >
                  {tc("spread.open")}
                </Button>
              ) : null}
              <Button
                variant="ghost"
                className="max-sm:hidden"
                onClick={() => onClose(null)}
                disabled={pending}
              >
                {tc("cancel")}
              </Button>
              <Button
                disabled={pending || !dirty}
                onClick={() => send([mine])}
                data-testid="save-rules"
              >
                {pending ? tc("saving") : tc("save")}
              </Button>
            </>
          ) : undefined
        }
      >
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
          <fieldset disabled={!can.change} className="min-w-0">
            {failed ? (
              <Alert tone="error" className="mb-5">
                {tc("failed")}
              </Alert>
            ) : null}
            <Row wide label={t("part.notice")} hint={t("hint.notice")}>
              <Select
                aria-label={t("part.notice")}
                value={String(rules.noticeDays)}
                onChange={(v) => change({ noticeDays: Number(v) })}
                options={numbers(withStored(NOTICE_DAYS, place.rules.noticeDays), (days) =>
                  days === 0 ? t("choice.sameDay") : t("choice.daysBefore", { days }),
                )}
                testId="notice-days"
              />
              <Select
                aria-label={t("choice.until")}
                value={rules.noticeUntil === null ? NONE : String(rules.noticeUntil)}
                onChange={(v) => change({ noticeUntil: orNull(v) })}
                options={[
                  ...numbers(withStored(HOURS, place.rules.noticeUntil), (h) =>
                    t("choice.untilTime", { time: hourText(h) }),
                  ),
                  { value: NONE, label: t("choice.untilMidnight") },
                ]}
                testId="notice-until"
              />
            </Row>
            <Row wide label={t("part.window")} hint={t("hint.window")}>
              <Select
                aria-label={t("part.window")}
                value={rules.windowMonths === null ? NONE : String(rules.windowMonths)}
                onChange={(v) => change({ windowMonths: orNull(v) })}
                options={[
                  ...numbers(withStored(MONTHS, place.rules.windowMonths), (months) =>
                    t("choice.months", { months }),
                  ),
                  { value: NONE, label: t("choice.anyMonth") },
                ]}
                testId="window-months"
              />
            </Row>
            <Row wide label={t("part.gap")} hint={t("hint.gap")}>
              <Select
                aria-label={t("part.gap")}
                value={String(rules.gapNights)}
                onChange={(v) => change({ gapNights: Number(v) })}
                options={numbers(GAPS, (nights) =>
                  nights === 0 ? t("choice.noNight") : t("choice.nights", { nights }),
                )}
                testId="gap-nights"
              />
            </Row>
            {keepable > 0 ? (
              <Row wide label={t("part.keep")} hint={t("hint.keep")}>
                <Select
                  aria-label={t("part.keep")}
                  value={String(rules.keepRooms)}
                  onChange={(v) => change({ keepRooms: Number(v) })}
                  options={numbers(
                    Array.from({ length: keepable + 1 }, (_, i) => i),
                    (rooms) => (rooms === 0 ? t("choice.noRoom") : t("choice.rooms", { rooms })),
                  )}
                  testId="keep-rooms"
                />
                {rules.keepRooms > 0 ? (
                  <Select
                    aria-label={t("choice.release")}
                    value={rules.releaseDays === null ? NONE : String(rules.releaseDays)}
                    onChange={(v) => change({ releaseDays: orNull(v) })}
                    options={[
                      { value: NONE, label: t("choice.always") },
                      ...numbers(withStored(RELEASE_DAYS, place.rules.releaseDays), (days) =>
                        days === 0 ? t("choice.untilDay") : t("choice.untilDays", { days }),
                      ),
                    ]}
                    testId="release-days"
                  />
                ) : null}
              </Row>
            ) : null}
            <p className="mt-4 border-t border-border pt-4 text-xs leading-relaxed text-muted">
              {t.rich("elsewhere", {
                calendar: (c) => (
                  <Link
                    href={`/calendar?propertyId=${place.propertyId}`}
                    className="font-semibold text-accent underline-offset-2 hover:underline"
                  >
                    {c}
                  </Link>
                ),
                base: (c) => (
                  <Link
                    href={`/calendar/settings?propertyId=${place.propertyId}#trip`}
                    className="font-semibold text-accent underline-offset-2 hover:underline"
                  >
                    {c}
                  </Link>
                ),
              })}
            </p>
          </fieldset>
          <div className="lg:sticky lg:top-5">
            <RulesPreview place={place} rules={rules} changed={dirty} />
          </div>
        </div>
      </Dialog>
      <SpreadRules
        open={spreading}
        onClose={() => setSpreading(false)}
        from={place}
        others={others}
        rules={rules}
        withThis={dirty}
        busy={pending}
        failed={failed}
        onSave={(changes) => send([...(dirty ? [mine] : []), ...changes])}
      />
    </>
  );
}
