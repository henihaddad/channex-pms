"use client";

import { useState, type ComponentProps } from "react";
import { useTranslations } from "next-intl";
import { askGuestsAction } from "@/app/(console)/reservations/check-in/check-in.actions";
import { useMay } from "@/components/doors";
import { announce, ConfirmSubmit } from "@/components/ui";
import type { Ask } from "@/server/check-in-desk";

/** A guest the team can write to about their check-in. */
export interface AskedGuest {
  bookingId: string;
  guestName: string;
  ask: Ask;
  /** They never had the link: it is an invitation, not a reminder. */
  first: boolean;
}

/**
 * Sends the link to the form to one guest or to several (spec 10 §10.6a). What goes out is shown
 * before it does, because a message to a guest cannot be taken back.
 */
export function AskCheckIn({
  guests,
  variant = "secondary",
  className,
  testId,
}: {
  guests: readonly AskedGuest[];
  variant?: NonNullable<ComponentProps<typeof ConfirmSubmit>["variant"]>;
  className?: string;
  testId?: string;
}) {
  const t = useTranslations("checkInDesk.ask");
  const [failed, setFailed] = useState(false);
  const may = useMay()("message:send");
  const [first] = guests;
  if (!first || !may) return null;
  const n = guests.length;
  return (
    <form
      className="flex flex-col items-start gap-1"
      action={async () => {
        const r = await askGuestsAction({ bookingIds: guests.map((g) => g.bookingId) }).catch(
          () => null,
        );
        setFailed(!r?.ok);
        announce(r?.ok ? t("sent", { n: r.asked.length }) : t("failed"));
      }}
    >
      <ConfirmSubmit
        variant={variant}
        size="sm"
        title={n === 1 ? t("title", { guest: first.guestName }) : t("titleMany", { n })}
        body={
          <>
            <p>{n === 1 ? t("body", { language: first.ask.language }) : t("bodyMany")}</p>
            <p
              lang={first.ask.lang}
              dir="auto"
              className="mt-3 max-h-60 overflow-y-auto rounded-control bg-default p-3 text-start break-words whitespace-pre-line text-foreground"
            >
              {first.ask.text}
            </p>
            {n === 1 ? null : (
              <p className="mt-2 text-xs">
                {t("example", { guest: first.guestName, language: first.ask.language })}
              </p>
            )}
          </>
        }
        confirmLabel={n === 1 ? t("send") : t("sendMany", { n })}
        cancelLabel={t("cancel")}
        pendingLabel={t("sending")}
        {...(className ? { className } : {})}
        {...(testId ? { testId } : {})}
        {...(n === 1
          ? {
              "aria-label": t(first.first ? "inviteName" : "remindName", {
                guest: first.guestName,
              }),
            }
          : {})}
      >
        {n > 1 ? t("many", { n }) : t(first.first ? "invite" : "remind")}
      </ConfirmSubmit>
      {failed ? (
        <span role="alert" className="text-xs text-danger">
          {t("failed")}
        </span>
      ) : null}
    </form>
  );
}
