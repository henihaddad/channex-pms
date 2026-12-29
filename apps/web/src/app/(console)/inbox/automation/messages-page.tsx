"use client";

import { useOptimistic, useState, useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Alert, Button, Card, cn, EmptyState, LinkButton, PageHeader } from "@/components/ui";
import { GuestLine, GuestMessages, GuestPicker } from "@/components/automatic/guest-view";
import { useSwitching } from "@/components/automatic/use-switching";
import { whenWords } from "@/components/automatic/words";
import { useChange } from "@/components/use-change";
import type { AutomaticPage, ListedMessage, Whose } from "@/server/automatic";
import { AddDialog } from "./add-dialog";
import { addReadyMadeAction, putAwayAction, stopPlaceAction } from "./automation.actions";
import { ANSWERS, answersAlone, Journey } from "./journey";
import { SentLog } from "./sent-log";
import { Stops } from "./stops";
import { Waiting } from "./waiting";

/** Automatic messages: the journey, and one guest reading it (spec 09 §9.5). */
export function MessagesPage({ page, added }: { page: AutomaticPage; added: string | null }) {
  const t = useTranslations("automatic");
  const router = useRouter();
  const path = usePathname();
  const { toast, busy, change } = useChange();
  const { turn, question } = useSwitching(change, busy);
  const [picking, pick] = useTransition();
  const [adding, setAdding] = useState(false);
  const [fresh, setFresh] = useState<string[]>(added ? [added] : []);
  const [messages, flip] = useOptimistic(
    page.messages,
    (all, { ids, on }: { ids: readonly string[]; on: boolean }) =>
      all.map((m) => (ids.includes(m.id) ? { ...m, enabled: on } : m)),
  );
  const [answers, stop] = useOptimistic(
    page.answers,
    (all, { id, on }: { id: string; on: boolean }) =>
      all.map((p) => (p.id === id ? { ...p, killSwitch: on } : p)),
  );
  const may = page.may.manage;

  const show = ({ guest, place }: Whose) =>
    pick(() =>
      router.replace(`${path}?${guest ? `guest=${guest}` : `place=${place}`}`, { scroll: false }),
    );
  const flipAll = (ids: string[], on: boolean, said: string) =>
    turn({ ids, on, said, meanwhile: () => flip({ ids, on }) });
  const add = (keys: string[]) => {
    let ids: string[] = [];
    change(
      async () => {
        ids = await addReadyMadeAction(keys);
        setAdding(false);
        setFresh(ids);
      },
      keys.length === 1
        ? t("added.one", { name: t(`ready.${keys[0]!}`) })
        : t("added.many", { n: keys.length }),
      { back: () => putAwayAction(ids) },
    );
  };
  const stopHere = (place: AutomaticPage["answers"][number], on: boolean) =>
    change(
      () => stopPlaceAction({ propertyId: place.id, on }),
      t(on ? "stops.saidStopped" : "stops.saidSends", { place: place.title }),
      {
        meanwhile: () => stop({ id: place.id, on }),
        back: () => stopPlaceAction({ propertyId: place.id, on: !on }),
      },
    );

  const usual = page.offered.filter((o) => o.usual);
  const off = messages.filter((m) => !m.enabled).map((m) => m.id);
  const empty = page.messages.length === 0;
  const now: AutomaticPage = { ...page, messages, answers };
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("title")}
        description={t("lead")}
        {...(may && !empty
          ? {
              actions: (
                <Button variant="primary" onClick={() => setAdding(true)} data-testid="add-open">
                  {t("add")}
                </Button>
              ),
            }
          : {})}
      />
      {page.waiting.length > 0 ? <Waiting waiting={page.waiting} /> : null}
      {!empty && may && off.length === messages.length ? (
        <Alert tone="info" live={false} data-testid="all-off">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="min-w-0 flex-1 basis-60">{t("allOff.text")}</span>
            <Button
              size="sm"
              variant="primary"
              disabled={busy}
              onClick={() => flipAll(off, true, t("said.allOn", { n: off.length }))}
              data-testid="switch-all-on"
            >
              {t("allOff.do", { n: off.length })}
            </Button>
          </div>
        </Alert>
      ) : null}
      {empty ? (
        <Card>
          <EmptyState
            title={t("empty.title")}
            description={t("empty.body")}
            {...(may
              ? {
                  action: (
                    <div className="flex flex-wrap gap-2">
                      <Button
                        variant="primary"
                        disabled={busy}
                        onClick={() => add(usual.map((o) => o.key))}
                        data-testid="add-usual"
                      >
                        {t("empty.add", { n: usual.length })}
                      </Button>
                      <Button variant="ghost" onClick={() => setAdding(true)}>
                        {t("empty.other")}
                      </Button>
                    </div>
                  ),
                }
              : {})}
            preview={
              <ol className="flex flex-col gap-3 text-sm">
                {usual.map((o) => (
                  <li key={o.key}>
                    <span className="block text-xs text-muted">{whenWords(t, o)}</span>
                    <strong className="font-semibold">{t(`ready.${o.key}`)}</strong>
                  </li>
                ))}
              </ol>
            }
          />
        </Card>
      ) : null}
      <div
        className={cn(
          "grid gap-5",
          !empty && "lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:items-start",
        )}
      >
        {empty ? null : (
          <>
            <Journey
              page={now}
              highlighted={fresh}
              busy={busy}
              onAdd={add}
              onSwitch={(m: ListedMessage, on) =>
                flipAll([m.id], on, t(on ? "said.on" : "said.off", { name: m.name }))
              }
            />
            {page.look ? (
              <section
                aria-label={t("look.title")}
                aria-busy={picking}
                className="flex min-w-0 flex-col rounded-card border border-border bg-background lg:sticky lg:top-20 lg:row-span-2 lg:max-h-[calc(100dvh-6rem)]"
                data-testid="as-a-guest"
              >
                <div className="flex flex-col gap-2.5 border-b border-border p-4">
                  <h2 className="font-display text-base font-bold">{t("look.title")}</h2>
                  <GuestPicker
                    guests={page.guests}
                    places={page.places}
                    look={page.look}
                    onPick={show}
                    busy={picking}
                  />
                  <GuestLine look={page.look} />
                </div>
                <div
                  className={cn(
                    "scrollbar min-h-0 flex-1 p-4 transition-opacity lg:overflow-y-auto",
                    picking && "opacity-50",
                  )}
                >
                  <GuestMessages look={page.look} editable />
                </div>
              </section>
            ) : null}
          </>
        )}
        <div className="flex min-w-0 flex-col gap-5">
          {empty && page.log.length === 0 ? null : <SentLog log={page.log} />}
          {empty ? (
            <Card
              title={t("answers.title")}
              description={t("answers.places", { n: answers.filter(answersAlone).length })}
              actions={
                <LinkButton href={ANSWERS} size="sm" variant="secondary">
                  {t("answers.open")}
                </LinkButton>
              }
            />
          ) : null}
          <Stops places={answers} may={may} onStop={stopHere} />
        </div>
      </div>
      {adding ? (
        <AddDialog
          offered={page.offered}
          busy={busy}
          onAdd={add}
          onClose={() => setAdding(false)}
        />
      ) : null}
      {question}
      {toast}
    </div>
  );
}
