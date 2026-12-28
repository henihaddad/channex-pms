"use client";

import { useEffect, useOptimistic, useRef, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import type { CleanerJob } from "@pms/jobs";
import { PhoneSwitch, type PhoneWords } from "@/components/phone-switch";
import { Alert, Button, Select } from "@/components/ui";
import {
  acceptAllAction,
  cleanerLanguageAction,
  cleanerOpenedAction,
  cleanerPhoneOffAction,
  cleanerPhoneOnAction,
  keepCleanerPhoneAction,
} from "./clean.actions";
import { JobCard } from "./job-card";
import { useOutbox } from "./use-outbox";

export type Group = "late" | "today" | "tomorrow" | "later";
const GROUPS: readonly Group[] = ["late", "today", "tomorrow", "later"];

/** Everything on the page that can be pressed: the jobs in the order in which they have to be done. */
export function CleanerJobs({
  token,
  host,
  groups,
}: {
  token: string;
  host: string;
  groups: Record<Group, CleanerJob[]>;
}) {
  const t = useTranslations("clean");
  const { waiting, send } = useOutbox();
  const [said, setSaid] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const fresh = GROUPS.flatMap((g) => groups[g]).filter((j) => j.state === "assigned");
  return (
    <>
      {/* always there, so that what is written into it is read out */}
      <div role="status" className="flex flex-col gap-3 empty:hidden">
        {waiting > 0 ? (
          <Alert tone="warning" live={false} data-testid="offline">
            {t("offline")}
          </Alert>
        ) : null}
        {said ? (
          <Alert tone="info" live={false} data-testid="said">
            {said}
          </Alert>
        ) : null}
      </div>
      {fresh.length > 1 ? (
        <Button
          variant="secondary"
          size="lg"
          disabled={busy}
          aria-busy={busy || undefined}
          onClick={() => start(() => acceptAllAction(token))}
          data-testid="all-yes"
        >
          {t("allYes", { n: fresh.length })}
        </Button>
      ) : null}
      {GROUPS.filter((g) => groups[g].length > 0).map((g) => (
        <section key={g} className="flex flex-col gap-3" data-testid={`group-${g}`}>
          <h2 className="text-sm font-bold text-muted">{t(`groups.${g}`)}</h2>
          <div
            className={
              g === "later"
                ? "overflow-hidden rounded-2xl border border-border bg-surface"
                : "flex flex-col gap-3"
            }
          >
            {groups[g].map((job) => (
              <JobCard
                key={job.id}
                token={token}
                host={host}
                job={job}
                folded={g === "later"}
                send={send}
                onSaid={setSaid}
              />
            ))}
          </div>
        </section>
      ))}
    </>
  );
}

/** The page and the mails in the language of whoever cleans, changed with one touch. */
export function Language({
  token,
  value,
  options,
}: {
  token: string;
  value: string;
  options: Array<{ value: string; label: string }>;
}) {
  const t = useTranslations("clean");
  const [, start] = useTransition();
  const [shown, show] = useOptimistic(value);
  return (
    <Select
      size="sm"
      aria-label={t("language")}
      value={shown}
      options={options}
      testId="language"
      className="w-32"
      onChange={(v) =>
        start(async () => {
          show(v);
          await cleanerLanguageAction(token, v);
        })
      }
    />
  );
}

/** Their phone says at once when a clean is new, changed or called off (spec 09 §9.13). */
export function OnThisPhone({
  token,
  ...rest
}: {
  token: string;
  who: string;
  publicKey: string;
  title: string;
  words: PhoneWords;
}) {
  return (
    <PhoneSwitch
      {...rest}
      register={(subscription) => cleanerPhoneOnAction(token, subscription)}
      keep={(subscription) => keepCleanerPhoneAction(token, subscription)}
      stop={(endpoint) => cleanerPhoneOffAction(token, endpoint)}
      className="rounded-2xl border border-border bg-surface p-5"
    />
  );
}

/**
 * Tells the host that the page was opened, once and from a person's browser, and keeps the page on
 * the phone so that it opens in a cellar too. Neither for the team, who only look at it.
 */
export function Opened({ token }: { token: string }) {
  const told = useRef(false);
  useEffect(() => {
    if (told.current) return;
    told.current = true;
    void cleanerOpenedAction(token).catch(() => undefined);
    if ("serviceWorker" in navigator)
      navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  }, [token]);
  return null;
}
