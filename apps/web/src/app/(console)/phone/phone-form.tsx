"use client";

import { useActionState, useState, useSyncExternalStore } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { PhoneSetting } from "@pms/core";
import { FormStack, Select, SubmitButton } from "@/components/ui";
import { clockPlace } from "@/lib/clock-place";
import { submitKept } from "@/lib/submit-kept";
import { savePhoneAction } from "./phone.actions";

const never = () => () => undefined;
const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const HOURS = Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, "0")}:00`).map((h) => ({
  value: h,
  label: h,
}));
const KINDS = ["bookings", "changes", "messages", "notices"] as const;

/** What the phones ring for, what they show while locked, and the hours they keep quiet. */
export function PhoneForm({
  setting,
  zones,
  chosen,
}: {
  setting: PhoneSetting;
  /** The clocks known here: the saved one and that of the first listing. */
  zones: Array<{ zone: string; place: string }>;
  /** Whether a phone is on already: before the first one, the clock is that of whoever sits here. */
  chosen: boolean;
}) {
  const t = useTranslations("phone.what");
  const locale = useLocale();
  const [saved, action, saving] = useActionState(savePhoneAction, null);
  const [touchedAfter, setTouchedAfter] = useState(-1);
  const [on, setOn] = useState({
    bookings: setting.bookings,
    changes: setting.changes,
    messages: setting.messages,
    notices: setting.notices,
    names: setting.names,
    quiet: setting.quiet !== null,
  });
  const [from, setFrom] = useState(setting.quiet?.from ?? "22:00");
  const [to, setTo] = useState(setting.quiet?.to ?? "07:00");
  const here = useSyncExternalStore(never, browserZone, () => null);
  const [picked, setPicked] = useState<string | null>(null);
  const all =
    here === null || zones.some((z) => z.zone === here)
      ? zones
      : [...zones, { zone: here, place: clockPlace(here, locale) }];
  const zone = picked ?? (chosen ? setting.timezone : (here ?? setting.timezone));
  const same = on.quiet && from === to;
  const box = (name: keyof typeof on) => (
    <label className="flex cursor-pointer items-start gap-3">
      <input
        type="checkbox"
        name={name}
        checked={on[name]}
        onChange={(e) => {
          const now = e.target.checked;
          setOn((x) => ({ ...x, [name]: now }));
        }}
        className="mt-0.5 h-4.5 w-4.5 shrink-0 rounded-md border-border accent-accent"
      />
      <span className="min-w-0">
        <span className="block text-sm font-medium">{t(`${name}.title`)}</span>
        <span className="block text-sm leading-relaxed text-muted">{t(`${name}.line`)}</span>
      </span>
    </label>
  );
  return (
    <form
      action={action}
      onSubmit={submitKept(action)}
      onChange={() => setTouchedAfter(saved?.saved ?? 0)}
      data-testid="phone-form"
    >
      <FormStack>
        <fieldset className="flex flex-col gap-3.5">
          <legend className="sr-only">{t("title")}</legend>
          {KINDS.map((k) => (
            <div key={k}>{box(k)}</div>
          ))}
        </fieldset>
        <div className="border-t border-border pt-4">{box("names")}</div>
        <div className="flex flex-col gap-3 border-t border-border pt-4">
          {box("quiet")}
          {on.quiet ? (
            <div className="grid grid-cols-2 gap-3 ps-7.5">
              <Select
                name="from"
                id="phone-from"
                label={t("from")}
                value={from}
                onChange={setFrom}
                options={HOURS}
                testId="phone-from"
              />
              <Select
                name="to"
                id="phone-to"
                label={t("to")}
                value={to}
                onChange={setTo}
                options={HOURS}
                testId="phone-to"
                {...(same ? { error: t("sameHour") } : {})}
              />
              {all.length > 1 ? (
                <div className="col-span-2">
                  <Select
                    name="timezone"
                    id="phone-zone"
                    label={t("clock")}
                    value={zone}
                    onChange={setPicked}
                    options={all.map((z) => ({ value: z.zone, label: z.place }))}
                    testId="phone-zone"
                  />
                </div>
              ) : null}
            </div>
          ) : null}
          {!on.quiet || all.length <= 1 ? (
            <input type="hidden" name="timezone" value={zone} />
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <SubmitButton disabled={saving || same} testId="phone-save">
            {t("save")}
          </SubmitButton>
          {saved && saved.saved > touchedAfter ? (
            <span role="status" className="text-sm text-muted" data-testid="phone-saved">
              {t("saved")}
            </span>
          ) : null}
        </div>
      </FormStack>
    </form>
  );
}
