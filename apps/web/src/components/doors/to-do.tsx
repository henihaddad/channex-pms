"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { codeIsOffAction } from "@/app/(console)/properties/getting-in/getting-in.actions";
import { Dotted } from "@/components/dotted";
import { Button, Card } from "@/components/ui";
import type { Change } from "@/components/use-change";
import { day } from "@/lib/format";
import type { CodeToDo } from "@pms/db";
import { SetCodeDialog } from "./set-dialog";

/** So many codes stand on the page at first; the guests further off are one press away. */
const FIRST = 5;

/**
 * What the doors still have to learn, and what they know for nobody any more (OPS-16). What whoever
 * cleans puts on a door is only counted: it stands on their own list.
 */
export function DoorsToDo({
  toSet,
  toTakeOff,
  mayChange,
  change,
  busy,
}: {
  toSet: readonly CodeToDo[];
  toTakeOff: readonly CodeToDo[];
  mayChange: boolean;
  change: Change;
  busy: boolean;
}) {
  const t = useTranslations("doors");
  const locale = useLocale();
  const [open, setOpen] = useState<CodeToDo | null>(null);
  const [all, setAll] = useState(false);
  const ours = toSet.filter((c) => !c.byCleaner);
  const shown = all || ours.length <= FIRST + 1 ? ours : ours.slice(0, FIRST);
  const last = ours.at(-1);
  const theirs = toSet.length - ours.length;
  if (ours.length === 0 && toTakeOff.length === 0) return null;
  const guest = (c: CodeToDo): string => c.guest ?? t("somebody");
  const door = (c: CodeToDo) => (
    <span className="block truncate text-sm font-semibold">
      <bdi>{c.room ? `${c.propertyTitle}, ${c.room}` : c.propertyTitle}</bdi>
    </span>
  );
  return (
    <Card title={t("title")} description={t("lead")} data-testid="doors-to-do">
      <ul className="divide-y divide-border">
        {shown.map((c) => (
          <li
            key={c.id}
            className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0"
            data-testid="code-to-do"
            data-due={c.due}
          >
            <span className="min-w-0 flex-1 basis-56">
              {door(c)}
              <span className="block text-sm text-muted">
                <Dotted
                  parts={[
                    guest(c),
                    <span key="when" className="whitespace-nowrap">
                      {t("arrives", { when: day(c.arrivalDate, locale) })}
                    </span>,
                    ...(c.due === "hours" ? [t("newHours")] : []),
                  ]}
                />
              </span>
            </span>
            {mayChange ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => setOpen(c)}
                aria-label={t("setOf", { guest: guest(c) })}
                data-testid="set-code-open"
              >
                {t("set", { opens: c.opens })}
              </Button>
            ) : null}
          </li>
        ))}
        {last && shown.length < ours.length ? (
          <li className="py-2">
            <Button size="sm" variant="ghost" onClick={() => setAll(true)} data-testid="more-codes">
              {t("more", { n: ours.length - shown.length, day: day(last.arrivalDate, locale) })}
            </Button>
          </li>
        ) : null}
        {toTakeOff.map((c) => (
          <li
            key={c.id}
            className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0"
            data-testid="code-to-take-off"
          >
            <span className="min-w-0 flex-1 basis-56">
              {door(c)}
              <span className="block text-sm text-muted">
                <Dotted
                  parts={[
                    <span key="why">{t("offTitle")}</span>,
                    <bdi key="code" dir="ltr">
                      {c.masked}
                    </bdi>,
                    t("offOf", { guest: guest(c) }),
                  ]}
                />
              </span>
            </span>
            {mayChange ? (
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() => {
                  const at = { propertyId: c.propertyId, codeId: c.id };
                  change(() => codeIsOffAction({ ...at, off: true }), t("saidOff"), {
                    back: () => codeIsOffAction({ ...at, off: false }),
                  });
                }}
                data-testid="code-is-off"
              >
                {t("off")}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {theirs > 0 ? (
        <p className="mt-3 text-xs text-muted">{t("withClean", { n: theirs })}</p>
      ) : null}
      {open ? (
        <SetCodeDialog key={open.id} code={open} onClose={() => setOpen(null)} change={change} />
      ) : null}
    </Card>
  );
}
