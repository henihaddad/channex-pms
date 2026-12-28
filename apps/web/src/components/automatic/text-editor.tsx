"use client";

import { useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useLocale, useTranslations } from "next-intl";
import { TEMPLATE_FIELDS, textWarnings, type TextWarning } from "@pms/core";
import { PickMenu } from "@/components/pick-menu";
import { cn, FieldError } from "@/components/ui";
import { listed } from "@/lib/format";
import { fromWords, pieces } from "@/lib/text-fields";
import { fieldWords } from "./words";

/** What some places have filled in and others not: put in so that its line is left out without it. */
const MAY_BE_EMPTY = /^(guide\.|unit\.(wifi_|access_)|host\.|property\.contact)/;

/** Both layers of the box: they wrap at the same letter because everything about them is the same. */
const LAYER =
  "col-start-1 row-start-1 min-h-44 w-full min-w-0 border-0 px-3.5 py-2.5 font-sans text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere pointer-coarse:text-base";

const RIGHT_TO_LEFT = new Set(["ar", "he", "fa", "ur"]);
/** The way a language is written, for a box that is still empty. */
const directionOf = (language: string): "rtl" | "ltr" =>
  RIGHT_TO_LEFT.has(language.slice(0, 2)) ? "rtl" : "ltr";

/** Type words where the cursor stands, as if by hand: the browser's own undo takes them back. */
function typeInto(box: HTMLTextAreaElement, words: string): void {
  box.focus({ preventScroll: true });
  if (document.execCommand("insertText", false, words)) return;
  box.setRangeText(words, box.selectionStart, box.selectionEnd, "end");
  box.dispatchEvent(new Event("input", { bubbles: true }));
}

/**
 * The text of a message in one language (spec 09 §9.3). What is filled in for each guest stands in
 * it as words in brackets, coloured; one press of Backspace takes such a field out whole.
 */
export function TextEditor({
  value,
  onChange,
  language,
  label,
  disabled = false,
  error,
}: {
  /** In words: "Hi [First name]". */
  value: string;
  onChange: (words: string) => void;
  language: string;
  label: string;
  disabled?: boolean;
  error?: string | null;
}) {
  const t = useTranslations("automatic");
  const te = useTranslations("automatic.editor");
  const locale = useLocale();
  const words = useMemo(() => fieldWords(t), [t]);
  const box = useRef<HTMLTextAreaElement>(null);
  /** Before anybody has clicked into the text, its end is where one goes on writing. */
  const visited = useRef(false);
  const [open, setOpen] = useState(false);
  const id = useId();
  const parts = pieces(value, words);
  const unknown = [...new Set(parts.filter((p) => p.kind === "unknown").map((p) => p.text))];
  const warnings = textWarnings(fromWords(value, words));
  const optional = /\{\{[^}]*\?\}\}/.test(fromWords(value, words));
  const direction = directionOf(language);
  const thing = (w: TextWarning): string => te(`warnings.${w}`);

  const insert = (field: string) => {
    setOpen(false);
    const el = box.current;
    if (!el) return;
    if (!visited.current) el.setSelectionRange(el.value.length, el.value.length);
    const name = words.label(field);
    const before = el.value.slice(0, el.selectionStart);
    const gap = before === "" || /[\s([«“"'’]$/.test(before) ? "" : " ";
    typeInto(el, `${gap}[${MAY_BE_EMPTY.test(field) ? words.ifAny(name) : name}]`);
  };
  /** Backspace after a field, or Delete before it, marks all of it; the key then takes it away. */
  const wholeField = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget;
    const back = e.key === "Backspace";
    if ((!back && e.key !== "Delete") || e.nativeEvent.isComposing) return;
    if (el.selectionStart !== el.selectionEnd) return;
    let from = 0;
    for (const p of parts) {
      const to = from + p.text.length;
      if (p.kind === "field" && el.selectionStart === (back ? to : from)) {
        el.setSelectionRange(from, to);
        return;
      }
      from = to;
    }
  };
  const groups = Object.entries(TEMPLATE_FIELDS) as Array<[string, readonly string[]]>;
  return (
    <div className="flex flex-col gap-2">
      {disabled ? null : (
        <div className="relative">
          <PickMenu
            items={groups.flatMap(([group, fields]) =>
              fields.map((f) => ({ id: f, name: words.label(f), group: t(`groups.${group}`) })),
            )}
            label={`+ ${te("insert")}`}
            search={te("search")}
            none={te("none")}
            open={open}
            onOpen={() => setOpen(true)}
            onPick={insert}
            onClose={() => {
              setOpen(false);
              const el = box.current;
              if (!visited.current) el?.setSelectionRange(el.value.length, el.value.length);
              el?.focus({ preventScroll: true });
            }}
            className="start-0 top-full mt-1.5"
          />
        </div>
      )}
      <div
        className={cn(
          "grid rounded-control border border-border-control bg-surface focus-within:border-accent",
          error && "border-danger",
        )}
      >
        <div
          aria-hidden="true"
          dir={direction}
          // iPhones move the text of a box in by three pixels that nothing takes away
          className={cn(LAYER, "text-transparent supports-[-webkit-touch-callout:none]:px-[17px]")}
        >
          {parts.map((p, i) =>
            p.kind === "text" ? (
              p.text
            ) : (
              <span
                key={i}
                className={cn(
                  "rounded box-decoration-clone",
                  p.kind === "field" ? "bg-accent-soft" : "bg-warning-soft",
                )}
              >
                {p.text}
              </span>
            ),
          )}
          {"\n"}
        </div>
        <textarea
          ref={box}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={wholeField}
          onFocus={() => (visited.current = true)}
          disabled={disabled}
          dir={direction}
          lang={language}
          maxLength={4_000}
          aria-label={label}
          aria-invalid={error ? true : undefined}
          aria-describedby={`${id}-notes`}
          placeholder={te("placeholder", { name: `[${words.label("guest.first_name")}]` })}
          className={cn(
            LAYER,
            "resize-none overflow-hidden rounded-control bg-transparent text-foreground outline-none placeholder:text-muted/80",
          )}
          data-testid="message-text"
        />
      </div>
      <div id={`${id}-notes`} className="flex flex-col gap-1 text-xs text-muted empty:hidden">
        {error ? <FieldError>{error}</FieldError> : null}
        {optional ? <p>{te("optional")}</p> : null}
        {unknown.length > 0 ? (
          <p className="text-warning-soft-foreground" data-testid="unknown-words">
            {te("unknown", { words: listed(unknown, locale) })}
          </p>
        ) : null}
        {warnings.length > 0 ? (
          <p className="text-warning-soft-foreground" data-testid="promo-warning">
            {te("warn", { things: listed(warnings.map(thing), locale) })}
          </p>
        ) : null}
      </div>
    </div>
  );
}
