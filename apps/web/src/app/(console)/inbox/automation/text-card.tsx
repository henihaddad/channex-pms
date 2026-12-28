"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { GUEST_LANGUAGES } from "@pms/core";
import { TextEditor } from "@/components/automatic/text-editor";
import { Alert, Button, Card, cn, Select } from "@/components/ui";
import { languageName, listed } from "@/lib/format";
import type { MessageForm } from "./draft-form";

/** The words themselves, in every language they are written in; the first one comes first. */
export function TextCard({
  form,
  before,
  set,
  disabled,
  wrong,
}: {
  form: MessageForm;
  /** As it was kept last, to see which languages were left behind. */
  before: MessageForm;
  set: (change: Partial<MessageForm>) => void;
  disabled: boolean;
  wrong: (language: string) => string | null;
}) {
  const te = useTranslations("automatic.editor");
  const locale = useLocale();
  const written = Object.keys(form.texts);
  const languages = [form.main, ...written.filter((l) => l !== form.main).sort(byName)];
  const [chosen, choose] = useState(form.main);
  const [fits, setFits] = useState<string | null>(null);
  const language = languages.includes(chosen) ? chosen : form.main;
  const name = (l: string): string => languageName(l, locale);
  const free = GUEST_LANGUAGES.filter((l) => !written.includes(l));
  const fallback = written.includes("en") ? "en" : form.main;

  const text = (l: string, words: string) => set({ texts: { ...form.texts, [l]: words } });
  const leaveOut = (gone: readonly string[]) => {
    const texts = Object.fromEntries(Object.entries(form.texts).filter(([l]) => !gone.includes(l)));
    const main = gone.includes(form.main) ? Object.keys(texts)[0]! : form.main;
    set({ texts, main });
    choose(main);
  };
  // one language was changed and the others were not: they may say something else now
  const changed = written.filter((l) => form.texts[l] !== before.texts[l]);
  const old = written.filter((l) => l in before.texts && !changed.includes(l));
  const state = `${changed.join()}|${old.join()}`;
  const behind = changed.length > 0 && old.length > 0 && fits !== state;
  return (
    <Card title={te("text")} className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <div
          className="flex flex-wrap items-center gap-1.5"
          role="group"
          aria-label={te("languages")}
        >
          {languages.map((l) => (
            <button
              key={l}
              type="button"
              aria-pressed={l === language}
              onClick={() => choose(l)}
              data-testid={`language-${l}`}
              className={cn(
                "inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-sm font-semibold transition-colors pointer-coarse:min-h-11",
                l === language
                  ? "bg-accent text-accent-foreground"
                  : "bg-default text-muted hover:text-foreground",
              )}
            >
              {name(l)}
              {wrong(l) ? (
                <span className="size-2 rounded-full bg-danger" aria-hidden="true" />
              ) : null}
            </button>
          ))}
          {!disabled && free.length > 0 ? (
            <Select
              aria-label={te("addLanguage")}
              size="sm"
              value=""
              onChange={(l) => {
                if (!l) return;
                text(l, "");
                choose(l);
              }}
              options={[
                { value: "", label: `+ ${te("addLanguage")}` },
                ...free.map((l) => ({ value: l, label: name(l) })),
              ]}
              className="w-44"
              testId="add-language"
            />
          ) : null}
        </div>
        <p className="text-xs text-muted">
          {written.length > 1
            ? te("reads", { fallback: name(fallback) })
            : te("readsOne", { language: name(form.main) })}
        </p>
      </div>
      <TextEditor
        key={language}
        value={form.texts[language] ?? ""}
        onChange={(words) => text(language, words)}
        language={language}
        label={`${te("text")}, ${name(language)}`}
        disabled={disabled}
        error={wrong(language)}
      />
      {behind && !disabled ? (
        <Alert tone="info" live={false} data-testid="old-languages">
          <div className="flex flex-col gap-2.5">
            <span>
              {te("othersOld", { n: old.length, languages: listed(old.map(name), locale) })}
            </span>
            <span className="flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" onClick={() => setFits(state)}>
                {te("theyFit")}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => leaveOut(old)}>
                {te("leaveOut")}
              </Button>
            </span>
          </div>
        </Alert>
      ) : null}
      {!disabled && written.length > 1 ? (
        <div>
          <Button size="sm" variant="ghost" onClick={() => leaveOut([language])}>
            {te("removeLanguage", { language: name(language) })}
          </Button>
        </div>
      ) : null}
    </Card>
  );
}

/** In the order guests' languages stand in everywhere. */
function byName(a: string, b: string): number {
  const at = (l: string): number => (GUEST_LANGUAGES as readonly string[]).indexOf(l);
  return at(a) - at(b);
}
