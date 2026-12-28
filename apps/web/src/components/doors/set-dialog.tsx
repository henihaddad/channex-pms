"use client";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import {
  codeIsNotOnAction,
  codeIsOnAction,
  guestCodeAction,
} from "@/app/(console)/properties/getting-in/getting-in.actions";
import { Alert, Button, Dialog, Facts } from "@/components/ui";
import type { Change } from "@/components/use-change";
import { moment } from "@/lib/format";
import type { CodeToDo } from "@pms/db";
import { CopyCode } from "./covered-code";

/** What the dialog needs to know of a code. */
export type CodeToSet = Pick<
  CodeToDo,
  | "id"
  | "propertyId"
  | "propertyTitle"
  | "timezone"
  | "guest"
  | "room"
  | "opens"
  | "due"
  | "alone"
  | "validFrom"
  | "validTo"
>;

/**
 * One code on its way to its door (OPS-16): what to type, for which hours, and the word that it
 * is done. From then on the guest may be told.
 */
export function SetCodeDialog({
  code: c,
  onClose,
  change,
}: {
  code: CodeToSet;
  onClose: () => void;
  change: Change;
}) {
  const t = useTranslations("doors");
  const locale = useLocale();
  const [open, setOpen] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const { propertyId, id: codeId } = c;
  useEffect(() => {
    let gone = false;
    guestCodeAction({ propertyId, codeId })
      .then((code) => {
        if (!gone) setOpen(code);
      })
      .catch(() => {
        if (!gone) setFailed(true);
      });
    return () => {
      gone = true;
    };
  }, [propertyId, codeId]);
  const guest = c.guest ?? t("somebody");
  const place = c.room ? `${c.propertyTitle}, ${c.room}` : c.propertyTitle;
  const isOn = () => {
    let was: Awaited<ReturnType<typeof codeIsOnAction>> = null;
    change(
      async () => {
        was = await codeIsOnAction({ propertyId, codeId });
        if (was === null) throw new Error("the code is gone");
      },
      t("saidOn", { guest }),
      { back: async () => was && codeIsNotOnAction({ propertyId, was }) },
    );
    onClose();
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={t("titleOf", { guest })}
      description={t(c.due === "hours" ? "how.hours" : c.alone ? "how.door" : "how.app", {
        opens: c.opens,
      })}
      testId="set-code"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("later")}
          </Button>
          <Button onClick={isOn} disabled={open === null} data-testid="code-is-on">
            {t("isOn", { opens: c.opens })}
          </Button>
        </>
      }
    >
      {failed ? <Alert tone="error">{t("failed")}</Alert> : null}
      <p className="flex min-h-12 flex-wrap items-baseline gap-x-4 gap-y-1">
        <bdi
          dir="ltr"
          className="font-display text-4xl font-bold tracking-wide tabular-nums"
          data-testid="code-to-set"
        >
          {open ?? <span className="text-muted">…</span>}
        </bdi>
        {open === null ? null : <CopyCode code={open} />}
      </p>
      <Facts
        items={[
          [t("at"), <bdi key="at">{place}</bdi>],
          [t("from"), moment(c.validFrom, locale, c.timezone)],
          [t("until"), moment(c.validTo, locale, c.timezone)],
        ]}
      />
      <p className="text-xs text-muted">{t("clock", { place: c.propertyTitle })}</p>
    </Dialog>
  );
}
