"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { OTA_CHANNELS } from "@pms/core";
import { Card, Checkbox, Field, Input, Segmented, Select } from "@/components/ui";
import { channelLabel } from "@/lib/format";
import { offered, type MessageForm } from "./draft-form";

/** Beyond this many places, one looks for them by name. */
const EASY_TO_SEE = 8;

const EVERYBODY: Pick<
  MessageForm,
  "places" | "channels" | "shortest" | "longest" | "skipLate" | "freeBefore" | "freeAfter"
> = {
  places: null,
  channels: [],
  shortest: "",
  longest: "",
  skipLate: false,
  freeBefore: false,
  freeAfter: false,
};
const narrowed = (f: MessageForm): boolean =>
  f.places !== null ||
  f.channels.length > 0 ||
  f.shortest !== "" ||
  f.longest !== "" ||
  f.skipLate ||
  f.freeBefore ||
  f.freeAfter;

const without = (list: readonly string[], one: string, wanted: boolean): string[] =>
  wanted ? [...list, one] : list.filter((x) => x !== one);

/** Everybody, or only some: by place, by channel, by the length of the stay. */
export function WhoCard({
  form,
  set,
  places,
  disabled,
  wrong,
}: {
  form: MessageForm;
  set: (change: Partial<MessageForm>) => void;
  places: ReadonlyArray<{ id: string; title: string }>;
  disabled: boolean;
  wrong: string | null;
}) {
  const t = useTranslations("automatic");
  const te = useTranslations("automatic.editor");
  const [some, setSome] = useState(narrowed(form));
  const [find, setFind] = useState("");
  const extra = offered(form);
  const wanted = find.trim().toLocaleLowerCase();
  const shown = places.filter(
    (p) => p.title.toLocaleLowerCase().includes(wanted) || form.places?.includes(p.id),
  );
  return (
    <Card title={te("who")} className="flex flex-col gap-5">
      <div>
        <Segmented
          label={te("who")}
          value={some ? "some" : "all"}
          onChange={(v) => {
            setSome(v === "some");
            if (v === "all") set(EVERYBODY);
          }}
          options={[
            { value: "all", label: te("everybody"), disabled },
            { value: "some", label: te("narrow"), disabled },
          ]}
          testId="message-who"
        />
      </div>
      {some ? (
        <div className="flex flex-col gap-5">
          {places.length > 1 ? (
            <div className="flex flex-col gap-2.5">
              <Select
                label={te("places")}
                value={form.places === null ? "all" : "some"}
                disabled={disabled}
                onChange={(v) => set({ places: v === "all" ? null : [] })}
                options={[
                  { value: "all", label: te("placesAll") },
                  { value: "some", label: te("placesSome") },
                ]}
                testId="message-places"
              />
              {form.places === null ? null : (
                <>
                  {places.length > EASY_TO_SEE ? (
                    <Input
                      type="search"
                      value={find}
                      onChange={(e) => setFind(e.target.value)}
                      aria-label={te("placesFind")}
                      placeholder={te("placesFind")}
                    />
                  ) : null}
                  <ul className="scrollbar grid max-h-60 gap-x-4 gap-y-2 overflow-y-auto sm:grid-cols-2">
                    {shown.map((p) => (
                      <li key={p.id}>
                        <Checkbox
                          checked={form.places?.includes(p.id) ?? false}
                          onChange={(on) => set({ places: without(form.places ?? [], p.id, on) })}
                          disabled={disabled}
                        >
                          <bdi>{p.title}</bdi>
                        </Checkbox>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          ) : null}
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 text-sm font-semibold">{te("channels")}</legend>
            <div className="flex flex-wrap gap-x-5 gap-y-2">
              {[...OTA_CHANNELS, "direct"].map((c) => (
                <Checkbox
                  key={c}
                  checked={form.channels.includes(c)}
                  onChange={(on) => set({ channels: without(form.channels, c, on) })}
                  disabled={disabled}
                  testId={`channel-${c}`}
                >
                  {channelLabel(c, t("look.direct"))}
                </Checkbox>
              ))}
            </div>
            <p className="text-xs text-muted">{te("channelsHint")}</p>
          </fieldset>
          <div className="flex flex-wrap items-start gap-3">
            <Field
              name="shortest"
              label={te("shortest")}
              type="number"
              inputMode="numeric"
              min={1}
              max={365}
              required={false}
              placeholder={te("anyLength")}
              value={form.shortest}
              onChange={(shortest) => set({ shortest })}
              disabled={disabled}
              error={wrong}
              className="w-40"
              testId="message-shortest"
            />
            <Field
              name="longest"
              label={te("longest")}
              type="number"
              inputMode="numeric"
              min={1}
              max={365}
              required={false}
              placeholder={te("anyLength")}
              value={form.longest}
              onChange={(longest) => set({ longest })}
              disabled={disabled}
              className="w-40"
            />
          </div>
          {extra.skipLate || extra.freeBefore || extra.freeAfter ? (
            <div className="flex flex-col gap-2.5">
              {extra.skipLate ? (
                <Checkbox
                  checked={form.skipLate}
                  onChange={(skipLate) => set({ skipLate })}
                  disabled={disabled}
                >
                  {te("skipLate")}
                </Checkbox>
              ) : null}
              {extra.freeBefore ? (
                <Checkbox
                  checked={form.freeBefore}
                  onChange={(freeBefore) => set({ freeBefore })}
                  disabled={disabled}
                  description={te("freeHint")}
                >
                  {te("freeBefore")}
                </Checkbox>
              ) : null}
              {extra.freeAfter ? (
                <Checkbox
                  checked={form.freeAfter}
                  onChange={(freeAfter) => set({ freeAfter })}
                  disabled={disabled}
                  description={te("freeHint")}
                >
                  {te("freeAfter")}
                </Checkbox>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}
