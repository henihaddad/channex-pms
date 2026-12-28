"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { TextEditor } from "@/components/automatic/text-editor";
import { LanguageTabs } from "@/components/language-tabs";
import { Alert, Button, Card } from "@/components/ui";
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
  const tl = useTranslations("perPlace.languages");
  const locale = useLocale();
  const written = Object.keys(form.texts);
  const [chosen, choose] = useState(form.main);
  const [fits, setFits] = useState<string | null>(null);
  const language = written.includes(chosen) ? chosen : form.main;
  const name = (l: string): string => languageName(l, locale);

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
      <LanguageTabs
        written={written}
        main={form.main}
        open={language}
        onOpen={choose}
        onAdd={
          disabled
            ? undefined
            : (l) => {
                text(l, "");
                choose(l);
              }
        }
        wrong={(l) => wrong(l) !== null}
      />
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
            {tl("remove", { language: name(language) })}
          </Button>
        </div>
      ) : null}
    </Card>
  );
}
