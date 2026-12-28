"use client";

import { useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import type { Permission } from "@pms/authz";
import { useMay } from "@/components/doors";
import { ConfirmSubmit, FieldError, SubmitButton } from "@/components/ui";
import type { ButtonVariant } from "@/components/ui/button";
import {
  endHereAction,
  keepFreeAction,
  leaveAsIsAction,
  letGoAction,
  sameGuestAction,
  writeToGuestAction,
  type Outcome,
} from "./double-bookings.actions";

const ACTS = {
  keep: keepFreeAction,
  letGo: letGoAction,
  same: sameGuestAction,
  leave: leaveAsIsAction,
  end: endHereAction,
  write: writeToGuestAction,
};
/** What each step asks for; a step that somebody may not take is not offered to them. */
const RIGHT: Record<keyof typeof ACTS, Permission> = {
  keep: "block:manage",
  letGo: "block:manage",
  same: "booking:modify",
  leave: "booking:read",
  end: "booking:cancel",
  write: "message:send",
};
type Acts = {
  [K in keyof typeof ACTS]: { act: K; input: Parameters<(typeof ACTS)[K]>[0] };
}[keyof typeof ACTS];

/**
 * One step out of a double booking. Two people can be on this page at once, and another guest
 * can book the home that was just offered: a step that comes too late says why, next to its
 * button, and the page behind it shows what is true now.
 */
export function Act({
  children,
  pending,
  variant = "secondary",
  confirm,
  testId,
  ...what
}: Acts & {
  children: ReactNode;
  pending?: string;
  variant?: ButtonVariant;
  confirm?: { title: string; body: string; yes: string; no: string };
  testId?: string;
}) {
  const t = useTranslations("doubleBookings.errors");
  const [problem, setProblem] = useState<string | null>(null);
  const may = useMay();
  const run = async () => {
    setProblem(null);
    // the pair was checked by the type above; a lookup by key loses that
    const act = ACTS[what.act] as (input: unknown) => Promise<Outcome | undefined>;
    try {
      const r = await act(what.input);
      // nothing comes back when the browser is already on its way to another page
      if (r && !r.ok) setProblem(t.has(r.code as "other") ? t(r.code as "other") : t("other"));
    } catch {
      setProblem(t("other"));
    }
  };
  if (!may(RIGHT[what.act])) return null;
  return (
    <form action={run} className="flex flex-col items-start gap-1">
      {confirm ? (
        <ConfirmSubmit
          title={confirm.title}
          body={confirm.body}
          confirmLabel={confirm.yes}
          cancelLabel={confirm.no}
          pendingLabel={pending}
          variant={variant}
          testId={testId}
        >
          {children}
        </ConfirmSubmit>
      ) : (
        <SubmitButton size="sm" variant={variant} pendingLabel={pending} testId={testId}>
          {children}
        </SubmitButton>
      )}
      {problem ? <FieldError>{problem}</FieldError> : null}
    </form>
  );
}
