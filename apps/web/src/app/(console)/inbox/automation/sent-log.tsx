"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Dotted } from "@/components/dotted";
import Link from "@/components/link";
import { Button, Card, Chip, Segmented, type ChipColor } from "@/components/ui";
import { reasonWords } from "@/components/automatic/words";
import { moment } from "@/lib/format";
import type { AutomaticPage } from "@/server/automatic";

type Logged = AutomaticPage["log"][number];
const SHOWN = 10;
type Which = "all" | Logged["state"];
const COLOUR: Record<Logged["state"], ChipColor> = {
  sent: "success",
  held: "warning",
  skipped: "default",
};

/** What each guest got, and why one message did not go out (AUTO-4). */
export function SentLog({ log }: { log: AutomaticPage["log"] }) {
  const t = useTranslations("automatic.log");
  const [which, setWhich] = useState<Which>("all");
  const [all, setAll] = useState(false);
  const some = log.filter((r) => which === "all" || r.state === which);
  return (
    <Card
      title={t("title")}
      {...(log.length > 0
        ? {
            actions: (
              <Segmented
                size="sm"
                label={t("filter")}
                value={which}
                onChange={setWhich}
                options={(["all", "sent", "held", "skipped"] as const).map((v) => ({
                  value: v,
                  label: t(`states.${v}`),
                }))}
                testId="log-filter"
              />
            ),
          }
        : {})}
    >
      {some.length === 0 ? (
        <p className="text-sm text-muted">{t(log.length === 0 ? "none" : "noneOf")}</p>
      ) : null}
      <ul className="-my-2 divide-y divide-border">
        {some.slice(0, all ? undefined : SHOWN).map((r) => (
          <Line key={r.id} r={r} />
        ))}
      </ul>
      {!all && some.length > SHOWN ? (
        <div>
          <Button size="sm" variant="ghost" onClick={() => setAll(true)}>
            {t("more", { n: some.length - SHOWN })}
          </Button>
        </div>
      ) : null}
    </Card>
  );
}

function Line({ r }: { r: Logged }) {
  const t = useTranslations("automatic");
  const locale = useLocale();
  const failed = r.state === "sent" && r.delivery === "failed";
  const guest = r.guestName ?? t("look.noName");
  const href = r.threadId
    ? `/inbox?thread=${r.threadId}`
    : r.bookingId
      ? `/reservations/${r.bookingId}`
      : null;
  return (
    <li
      className="flex items-start justify-between gap-4 py-2.5 text-sm"
      data-testid="run-row"
      data-state={r.state}
    >
      <div className="min-w-0">
        <p className="truncate font-medium">
          {href ? (
            <Link href={href} className="hover:underline">
              <bdi>{guest}</bdi>
            </Link>
          ) : (
            <bdi>{guest}</bdi>
          )}
        </p>
        <p className="text-xs text-muted">
          <Dotted
            parts={[
              r.name,
              r.propertyTitle,
              <span key="at" className="whitespace-nowrap">
                {moment(r.at, locale, r.timezone)}
              </span>,
            ]}
          />
        </p>
        {r.reason ? <p className="text-xs text-muted">{reasonWords(t, r.reason, locale)}</p> : null}
      </div>
      <Chip size="sm" color={failed ? "danger" : COLOUR[r.state]}>
        {t(failed ? "log.one.failed" : `log.one.${r.state}`)}
      </Chip>
    </li>
  );
}
