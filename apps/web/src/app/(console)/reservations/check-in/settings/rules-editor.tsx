"use client";

import { useRef, useState, type KeyboardEvent } from "react";
import { useLocale, useTranslations } from "next-intl";
import {
  fillRules,
  MAX_RULES_TEXT,
  RULES_VARIABLES,
  STARTER_RULES,
  type CheckInSettings,
  type RulesValues,
} from "@pms/core";
import { May, ReadOnly } from "@/components/doors";
import { RulesText } from "@/components/rules-text";
import { announce, Button, Card, cn } from "@/components/ui";

type Rules = CheckInSettings["rules"];
/** The names of the variables in the catalogue, where a dot would start a new level. */
const key = (variable: string) => variable.replace(".", "_");

/**
 * The house rules in every language the host writes them in, next to what the next guest will
 * really read: their name, their dates, their listing. A guest reads their own language where
 * there is one.
 */
export function RulesEditor({
  rules,
  languages,
  sample,
  missing,
  onChange,
}: {
  rules: Rules;
  languages: Readonly<Record<string, string>>;
  sample: Readonly<Record<string, RulesValues>> | null;
  /** There is no text yet in any language. */
  missing: boolean;
  onChange: (rules: Rules) => void;
}) {
  const t = useTranslations("checkInSetup.rules");
  const written = (l: string) => (rules.texts[l] ?? "").trim() !== "";
  const all = Object.keys(languages);
  // the host's own language first, where it is one a guest can read
  const mine = useLocale();
  const [language, setLanguage] = useState(
    [mine, ...all].find(written) ?? (all.includes(mine) ? mine : (all[0] ?? "en")),
  );
  const box = useRef<HTMLTextAreaElement>(null);
  const text = rules.texts[language] ?? "";
  const filled = fillRules(text, sample?.[language] ?? {});
  const starter = STARTER_RULES[language];
  const write = (next: string) =>
    onChange({ ...rules, texts: { ...rules.texts, [language]: next } });
  const insert = (variable: string) => {
    const { selectionStart: from = text.length, selectionEnd: to = text.length } =
      box.current ?? {};
    const word = `{{${variable}}}`;
    write(text.slice(0, from) + word + text.slice(to));
    announce(t("inserted", { name: t(`vars.${key(variable)}`) }));
    // after React has put the new text in: the cursor goes behind what was inserted
    requestAnimationFrame(() => {
      box.current?.focus();
      box.current?.setSelectionRange(from + word.length, from + word.length);
    });
  };
  /** The arrows go from tab to tab, the way the page reads. */
  const onTabKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (step === undefined) return;
    const rtl = document.documentElement.dir === "rtl" ? -1 : 1;
    const at = all.indexOf(language) + step * rtl;
    const next = all[(at + all.length) % all.length]!;
    setLanguage(next);
    document.getElementById(`rules-tab-${next}`)?.focus();
  };
  const known = (v: string) => (RULES_VARIABLES as readonly string[]).includes(v);
  return (
    <Card
      id="rules"
      title={t("title")}
      description={t("sub")}
      className="flex scroll-mt-24 flex-col gap-4"
      data-testid="rules-editor"
    >
      <div role="tablist" aria-label={t("language")} className="flex flex-wrap gap-1.5">
        {all.map((l) => (
          <button
            key={l}
            id={`rules-tab-${l}`}
            type="button"
            role="tab"
            aria-selected={l === language}
            aria-controls="rules-panel"
            tabIndex={l === language ? 0 : -1}
            onClick={() => setLanguage(l)}
            onKeyDown={onTabKey}
            data-testid={`rules-tab-${l}`}
            className={cn(
              "inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3.5 text-[13px] font-semibold pointer-coarse:min-h-11",
              l === language
                ? "border-accent bg-selected text-foreground"
                : "border-border-control text-muted hover:text-foreground",
            )}
          >
            <span className="inline-block first-letter:uppercase">{languages[l]}</span>
            {written(l) ? (
              <>
                <span aria-hidden="true" className="text-success">
                  ✓
                </span>
                <span className="sr-only">{t("has")}</span>
              </>
            ) : null}
          </button>
        ))}
      </div>
      <div
        id="rules-panel"
        role="tabpanel"
        aria-labelledby={`rules-tab-${language}`}
        className="grid grid-cols-[minmax(0,1fr)] gap-5 lg:grid-cols-2"
      >
        <ReadOnly unless="property:update" quiet>
          {" "}
          <div className="flex min-w-0 flex-col gap-3">
            <label htmlFor="rules-text" className="text-sm font-semibold">
              {t("text", { language: languages[language] ?? language })}
            </label>
            {text === "" && starter ? (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-control bg-default px-4 py-3 text-[13px] text-muted">
                <p className="min-w-0 flex-1 basis-56">{t("startHint")}</p>
                <Button size="sm" onClick={() => write(starter)} data-testid="rules-start">
                  {t("start")}
                </Button>
              </div>
            ) : null}
            <textarea
              id="rules-text"
              ref={box}
              value={text}
              lang={language}
              maxLength={MAX_RULES_TEXT}
              onChange={(e) => write(e.target.value)}
              aria-describedby="rules-hint"
              aria-invalid={missing || undefined}
              data-testid="rules-text"
              className="min-h-96 w-full rounded-control border border-border-control bg-surface px-3.5 py-3 text-sm leading-relaxed [unicode-bidi:plaintext] aria-invalid:border-danger"
            />
            <p id="rules-hint" className="text-xs text-muted">
              {t("hint")}
            </p>
            <May do="property:update">
              <div>
                <p className="text-xs font-semibold text-muted">{t("insert")}</p>
                <ul className="mt-1.5 flex flex-wrap gap-1.5">
                  {RULES_VARIABLES.map((v) => (
                    <li key={v}>
                      <button
                        type="button"
                        onClick={() => insert(v)}
                        className="min-h-7 rounded-full border border-border-control px-2.5 text-xs font-semibold hover:bg-default pointer-coarse:min-h-11"
                        data-testid={`insert-${key(v)}`}
                      >
                        {t(`vars.${key(v)}`)}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            </May>
            <label className="flex cursor-pointer items-start gap-2.5 text-sm">
              <input
                type="checkbox"
                checked={rules.draw}
                onChange={(e) => onChange({ ...rules, draw: e.target.checked })}
                aria-describedby="rules-draw-hint"
                data-testid="rules-draw"
                className="mt-0.5 h-4.5 w-4.5 shrink-0 rounded-md border-border accent-accent"
              />
              <span>
                <span className="block font-semibold">{t("draw")}</span>
                <span id="rules-draw-hint" className="block text-xs leading-relaxed text-muted">
                  {t("drawHint")}
                </span>
              </span>
            </label>
          </div>
        </ReadOnly>
        <div className="flex min-w-0 flex-col gap-3">
          <p className="text-sm font-semibold">{t(sample ? "preview" : "previewNobody")}</p>
          {filled.unknown.length > 0 || (sample && filled.missing.length > 0) ? (
            <ul className="flex flex-col gap-1 rounded-control bg-warning-soft px-4 py-3 text-[13px] text-warning-soft-foreground">
              {filled.unknown.map((v) => (
                <li key={v}>{t("unknown", { name: `{{${v}}}` })}</li>
              ))}
              {sample
                ? filled.missing.map((v) => (
                    <li key={v}>{t("missing", { name: known(v) ? t(`vars.${key(v)}`) : v })}</li>
                  ))
                : null}
            </ul>
          ) : null}
          <div
            className="max-h-[36rem] min-h-40 overflow-y-auto rounded-card border border-border bg-surface-secondary p-5"
            data-testid="rules-preview"
          >
            {text.trim() ? (
              <RulesText text={filled.text} locale={language} />
            ) : (
              <p className="text-sm text-muted">
                {t("empty", { language: languages[language] ?? language })}
              </p>
            )}
          </div>
        </div>
      </div>
    </Card>
  );
}
