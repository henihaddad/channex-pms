"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Dotted } from "@/components/dotted";
import { Button, Chip } from "@/components/ui";
import { exactMoney, stay, timeLeft } from "@/lib/format";
import type { RequestView } from "@/server/requests";
import { Outcome, RequestCard } from "../reservations/requests/request-card";

/**
 * The Airbnb request a conversation is about, above the messages, where it cannot scroll away
 * (spec 09 §9.12): one line with what the answer depends on, and the answers one press below it.
 * On a wide screen it stands in the panel beside the conversation instead.
 */
export function RequestBar({ r, mayAnswer }: { r: RequestView; mayAnswer: boolean }) {
  const t = useTranslations("requests");
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const waits = r.state === "open";
  const left = r.minutesLeft;
  return (
    <section
      aria-label={t(`here.${r.kind}`)}
      className="border-b border-default bg-surface-secondary min-[85rem]:hidden"
      data-testid="request-bar"
      data-state={r.state}
    >
      <div className="flex items-center justify-between gap-3 px-4 py-2.5 lg:px-5">
        <div className="min-w-0 flex-1 text-[13px]">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 font-semibold">
            {t(`here.${r.kind}`)}
            {waits && left !== null ? (
              <Chip size="sm" color={left <= 180 ? "danger" : "warning"}>
                {left > 0 ? t("left", { time: timeLeft(left, locale) }) : t("over")}
              </Chip>
            ) : waits || r.state === "deciding" ? null : (
              <Outcome r={r} />
            )}
          </p>
          <p className="mt-0.5 text-muted">
            <Dotted
              parts={[
                r.from && r.to ? stay(r.from, r.to, locale) : null,
                r.worthMinor === null ? null : exactMoney(r.worthMinor, r.currency, locale),
                r.state === "deciding"
                  ? t("sending")
                  : r.room
                    ? r.room.free
                      ? t("free")
                      : r.room.by
                        ? t("takenBy", { guest: r.room.by })
                        : t("taken")
                    : null,
              ]}
            />
          </p>
        </div>
        <Button
          size="sm"
          className="shrink-0"
          variant={waits && mayAnswer && !open ? "primary" : "secondary"}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          data-testid="request-look"
        >
          {t(open ? "here.close" : waits && mayAnswer ? "here.answer" : "here.look")}
        </Button>
      </div>
      {open ? (
        <div className="relative max-h-[60dvh] overflow-y-auto border-t border-default bg-surface px-4 py-4 lg:px-5">
          <RequestCard r={r} mayAnswer={mayAnswer} within="bar" />
        </div>
      ) : null}
    </section>
  );
}
