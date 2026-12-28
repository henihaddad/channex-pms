"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { MOMENTS, type MessageProblem } from "@pms/core";
import { GuestLine, GuestMessages, GuestPicker } from "@/components/automatic/guest-view";
import { useSwitching } from "@/components/automatic/use-switching";
import { fieldWords } from "@/components/automatic/words";
import {
  Alert,
  Button,
  Card,
  Chip,
  Description,
  EmptyState,
  LinkButton,
  PageHeader,
} from "@/components/ui";
import { ASK_FIRST, useChange } from "@/components/use-change";
import { languageName } from "@/lib/format";
import type { MessageEditorPage, WasOn } from "@/server/automatic";
import {
  bringBackAction,
  keepMessageAction,
  putAwayAction,
  testMailAction,
} from "./automation.actions";
import { draftOf, formOf, problemsOf, type MessageForm } from "./draft-form";
import { TextCard } from "./text-card";
import { TrialCard } from "./trial-card";
import { useGuestLook } from "./use-guest-look";
import { WhenCard } from "./when-card";
import { WhoCard } from "./who-card";

const LIST = "/inbox/automation";

/** One automatic message: when it goes, what it says, who gets it, and a guest reading it. */
export function MessageEditor({ page }: { page: MessageEditorPage }) {
  const t = useTranslations("automatic");
  const te = useTranslations("automatic.editor");
  const locale = useLocale();
  const router = useRouter();
  const words = useMemo(() => fieldWords(t), [t]);
  const { toast, busy, change } = useChange();
  const { turn, question } = useSwitching(change, busy);
  const [id, setId] = useState(page.id);
  const [kept, setKept] = useState(() => formOf(page.draft, words));
  const [form, setForm] = useState(kept);
  /** Somebody has tried to keep it: from then on it says what is wrong as one types. */
  const [checked, setChecked] = useState(false);
  const [was, setWas] = useState<WasOn | null>(null);
  const draft = useMemo(() => draftOf(form, words), [form, words]);
  const before = useMemo(() => draftOf(kept, words), [kept, words]);
  const { look, whose, setWhose } = useGuestLook(id, draft, page.look);
  const dirty = JSON.stringify(draft) !== JSON.stringify(before);
  useEffect(() => {
    if (!dirty) return;
    const stay = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", stay);
    return () => window.removeEventListener("beforeunload", stay);
  }, [dirty]);

  const may = page.may.manage;
  const set = (some: Partial<MessageForm>) => setForm((f) => ({ ...f, ...some }));
  const problems = checked ? problemsOf(form, words) : [];
  const spec = MOMENTS[form.trigger].days;
  const say = (p: MessageProblem): string => {
    if (p.what === "field")
      return te("problem.field", { field: p.field, language: languageName(p.language, locale) });
    return te(`problem.${p.what}`, {
      language: languageName(form.main, locale),
      min: spec?.min ?? 0,
      max: spec?.max ?? 0,
    });
  };
  const wrong = (what: MessageProblem["what"]): string | null => {
    const p = problems.find((x) => x.what === what);
    return p ? say(p) : null;
  };
  const wrongText = (language: string): string | null => {
    const p = problems.find((x) =>
      x.what === "field" ? x.language === language : x.what === "text" && language === form.main,
    );
    return p ? say(p) : null;
  };

  /** Keep what is written; null when something has to be put right first. */
  const keep = async (): Promise<string | null> => {
    setChecked(true);
    if (problemsOf(form, words).length > 0) return null;
    const r = await keepMessageAction({ id, draft, madeFrom: page.madeFrom });
    if (!("id" in r)) return null;
    setId(r.id);
    setKept(form);
    setChecked(false);
    return r.id;
  };
  const name = form.name.trim();
  /** A new message is seen in its place among the others; an old one stays open. */
  const after = (now: string | null) => {
    if (!page.id && now) router.push(`${LIST}?added=${now}`);
  };
  const save = () => {
    const old = { form: kept, draft: before };
    let now: string | null = null;
    change(
      async () => {
        now = await keep();
        return now ?? ASK_FIRST;
      },
      t("said.saved", { name }),
      {
        done: () => after(now),
        ...(page.id
          ? {
              back: async () => {
                await keepMessageAction({ id, draft: old.draft, madeFrom: page.madeFrom });
                setKept(old.form);
                // what was typed since the save is not thrown away with it
                setForm((f) => (f === form ? old.form : f));
              },
            }
          : {}),
      },
    );
  };
  const switchTo = (on: boolean) => {
    let now: string | null = null;
    turn({
      ids: async () => {
        now = dirty || !id ? await keep() : id;
        return now ? [now] : null;
      },
      on,
      said: t(on ? "said.on" : "said.off", { name }),
      done: () => after(now),
    });
  };
  const remove = () =>
    change(
      async () => {
        const [w] = await putAwayAction([page.id!]);
        setWas(w ?? null);
      },
      t("said.deleted", { name }),
    );
  const bringBack = () =>
    change(
      () => bringBackAction([was ?? { id: page.id!, enabled: false, since: null }]),
      t("said.saved", { name }),
    );
  const mail = () => {
    let to: string | null = null;
    change(
      async () => {
        ({ to } = await testMailAction({ id, draft, whose }));
      },
      () => (to ? te("mailSent", { to }) : te("mailNone")),
    );
  };

  const crumb = [
    { href: LIST, label: t("title") },
    { label: page.id ? <bdi>{kept.name}</bdi> : te("new") },
  ];
  if (page.gone)
    return (
      <div className="flex flex-col gap-5">
        <PageHeader crumb={crumb} title={<bdi>{kept.name}</bdi>} tabs={false} />
        <Card>
          <EmptyState
            title={te("gone")}
            action={
              <div className="flex flex-wrap gap-2">
                {may ? (
                  <Button
                    variant="primary"
                    onClick={bringBack}
                    disabled={busy}
                    data-testid="bring-back"
                  >
                    {te("back")}
                  </Button>
                ) : null}
                <LinkButton href={LIST}>{te("toList")}</LinkButton>
              </div>
            }
          />
        </Card>
        {toast}
      </div>
    );
  const blank = !(draft.texts[draft.mainLocale] ?? "").trim();
  return (
    <div className="flex flex-col gap-5" data-testid="message-editor">
      <PageHeader
        crumb={crumb}
        title={name ? <bdi>{form.name}</bdi> : te("new")}
        tabs={false}
        {...(page.id
          ? {
              actions: (
                <Chip size="sm" color={page.enabled ? "success" : "default"}>
                  {t(page.enabled ? "list.on" : "list.off")}
                </Chip>
              ),
            }
          : {})}
      />
      {may ? null : (
        <Alert tone="info" live={false}>
          {te("readOnly")}
        </Alert>
      )}
      <div className="grid gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:items-start">
        <div className="flex min-w-0 flex-col gap-5">
          <WhenCard form={form} set={set} disabled={!may} wrong={wrong} />
          <TextCard form={form} before={kept} set={set} disabled={!may} wrong={wrongText} />
          <WhoCard
            form={form}
            set={set}
            places={page.places}
            disabled={!may}
            wrong={wrong("nights")}
          />
          {may ? (
            <>
              <Card title={te("more")}>
                <div className="flex flex-col items-start gap-3">
                  <div>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={mail}
                      disabled={busy || blank}
                      data-testid="test-send"
                    >
                      {te("mail")}
                    </Button>
                    <Description className="mt-1.5">{te("mailHint")}</Description>
                  </div>
                  {page.id ? (
                    <div className="flex flex-wrap gap-2">
                      <LinkButton href={`${LIST}/new?copy=${page.id}`} size="sm">
                        {te("copy")}
                      </LinkButton>
                      <Button
                        variant="danger"
                        size="sm"
                        onClick={remove}
                        disabled={busy}
                        data-testid="message-delete"
                      >
                        {te("delete")}
                      </Button>
                    </div>
                  ) : null}
                </div>
              </Card>
              <div className="sticky bottom-[calc(env(safe-area-inset-bottom)+4rem)] z-20 flex flex-wrap items-center gap-2 rounded-card border border-border bg-surface px-4 py-3 shadow-float lg:bottom-4">
                {page.enabled ? (
                  <>
                    <Button
                      variant="primary"
                      onClick={save}
                      disabled={busy || !dirty}
                      data-testid="message-save"
                    >
                      {te("save")}
                    </Button>
                    <Button
                      variant="ghost"
                      onClick={() => switchTo(false)}
                      disabled={busy}
                      data-testid="message-off"
                    >
                      {te("switchOff")}
                    </Button>
                  </>
                ) : (
                  <>
                    <Button
                      variant="primary"
                      onClick={() => switchTo(true)}
                      disabled={busy}
                      data-testid="message-on"
                    >
                      {te("saveOn")}
                    </Button>
                    <Button
                      variant="secondary"
                      onClick={save}
                      disabled={busy || (page.id !== null && !dirty)}
                      data-testid="message-save"
                    >
                      {te("save")}
                    </Button>
                  </>
                )}
                <a
                  href="#as-a-guest"
                  className="ms-auto text-sm font-semibold text-accent hover:underline lg:hidden"
                >
                  {te("readIt")}
                </a>
                {problems.length > 0 ? (
                  <p role="alert" className="basis-full text-sm font-medium text-danger">
                    {te("notSaved")}
                  </p>
                ) : null}
              </div>
            </>
          ) : null}
        </div>
        <div className="flex min-w-0 flex-col gap-5 lg:sticky lg:top-20">
          <section
            id="as-a-guest"
            aria-label={t("look.title")}
            className="flex min-w-0 scroll-mt-20 flex-col gap-4 rounded-card border border-border bg-background p-4"
            data-testid="as-a-guest"
          >
            <div className="flex flex-col gap-2.5">
              <h2 className="font-display text-base font-bold">{t("look.title")}</h2>
              {look ? (
                <>
                  <GuestPicker
                    guests={page.guests}
                    places={page.places}
                    look={look}
                    onPick={setWhose}
                  />
                  <GuestLine look={look} />
                </>
              ) : null}
            </div>
            {blank || !look ? (
              <p className="text-sm text-muted">{te("nothingYet")}</p>
            ) : (
              <GuestMessages look={look} alone />
            )}
          </section>
          <TrialCard id={id} draft={draft} />
        </div>
      </div>
      {question}
      {toast}
    </div>
  );
}
