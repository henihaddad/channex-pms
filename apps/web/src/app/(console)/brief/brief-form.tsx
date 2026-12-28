"use client";

import { useActionState, useState, useSyncExternalStore } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { BriefSetting } from "@pms/core";
import { FieldError, FormStack, Select, SubmitButton } from "@/components/ui";
import { clockPlace } from "@/lib/clock-place";
import { submitKept } from "@/lib/submit-kept";
import { saveBriefAction } from "./brief.actions";

const never = () => () => undefined;
const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** The hour, the days and whose clock; one button starts it, and one stops it. */
export function BriefForm({
  setting,
  zones,
  hours,
  days,
}: {
  setting: BriefSetting;
  /** The clocks known here: the saved one and that of the first listing. */
  zones: Array<{ zone: string; place: string }>;
  hours: Array<{ value: string; label: string }>;
  days: Array<{ day: number; short: string; long: string }>;
}) {
  const t = useTranslations("brief");
  const locale = useLocale();
  const [refused, action, saving] = useActionState(saveBriefAction, null);
  const [hour, setHour] = useState(String(setting.hour));
  const [chosen, setChosen] = useState(setting.weekdays);
  // known in the browser only: null while the page still is what the server sent
  const here = useSyncExternalStore(never, browserZone, () => null);
  const [picked, setPicked] = useState<string | null>(null);
  const all =
    here === null || zones.some((z) => z.zone === here)
      ? zones
      : [...zones, { zone: here, place: clockPlace(here, locale) }];
  // before the first one, the clock of whoever sits here; afterwards the one they saved
  const zone = picked ?? (setting.enabled ? setting.timezone : (here ?? setting.timezone));
  return (
    <form action={action} onSubmit={submitKept(action)} data-testid="brief-form">
      <FormStack>
        <div className="grid gap-4 sm:grid-cols-2">
          <Select
            name="hour"
            id="brief-hour"
            label={t("hour")}
            value={hour}
            onChange={setHour}
            options={hours}
            testId="brief-hour"
          />
          {all.length > 1 ? (
            <Select
              name="timezone"
              id="brief-zone"
              label={t("clock")}
              value={zone}
              onChange={setPicked}
              options={all.map((z) => ({ value: z.zone, label: z.place }))}
              testId="brief-zone"
            />
          ) : (
            <input type="hidden" name="timezone" value={zone} />
          )}
        </div>
        <fieldset aria-describedby={refused ? "brief-days-error" : undefined}>
          <legend className="mb-1.5 text-sm font-medium">{t("days")}</legend>
          <div className="flex flex-wrap gap-1.5">
            {days.map((d) => (
              <label
                key={d.day}
                className="cursor-pointer rounded-full border border-border-control px-3 py-1.5 text-sm has-checked:border-accent has-checked:bg-selected has-checked:font-semibold has-focus-visible:outline-2 has-focus-visible:outline-accent pointer-coarse:py-2.5"
              >
                <input
                  type="checkbox"
                  name="weekday"
                  value={d.day}
                  aria-label={d.long}
                  checked={chosen.includes(d.day)}
                  onChange={(e) =>
                    setChosen((x) =>
                      e.target.checked ? [...x, d.day] : x.filter((y) => y !== d.day),
                    )
                  }
                  className="sr-only"
                />
                {d.short}
              </label>
            ))}
          </div>
          {refused && chosen.length === 0 ? (
            <FieldError id="brief-days-error">{t("noDays")}</FieldError>
          ) : null}
        </fieldset>
        <div className="flex flex-wrap items-center gap-2">
          <SubmitButton name="on" value="yes" disabled={saving} testId="brief-on">
            {setting.enabled ? t("save") : t("start")}
          </SubmitButton>
          {setting.enabled ? (
            <SubmitButton
              name="on"
              value="no"
              variant="tertiary"
              disabled={saving}
              testId="brief-off"
            >
              {t("stop")}
            </SubmitButton>
          ) : null}
        </div>
      </FormStack>
    </form>
  );
}
