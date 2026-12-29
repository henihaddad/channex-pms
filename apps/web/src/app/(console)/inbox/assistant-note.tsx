"use client";

import { useLocale, useTranslations } from "next-intl";
import { cn } from "@/components/ui";
import { languageName } from "@/lib/format";
import { useRemembered } from "@/lib/use-remembered";
import { Spark, type Helping } from "./assistant-menu";

/** What came back from a model or a translator, and what stood in the box before. */
export interface Made {
  how: Helping;
  /** `device`: the browser translated it and nothing left this computer. */
  by: "model" | "device";
  was: string;
  wasTouched: boolean;
  /** What the facts did not settle. */
  open: readonly string[];
  /** Numbers and details to look at twice. */
  check: readonly string[];
  /** The sender's own words, when the guest gets a translation of them. */
  original: string | null;
  to: string | null;
}

/** One line under the box while something is asked for, when it waits, and when it did not work. */
export interface HelpLine {
  tone: "busy" | "ready" | "trouble";
  text: string;
  actions: ReadonlyArray<{ label: string; run: () => void }>;
}

export function AssistantLine({ tone, text, actions }: HelpLine) {
  return (
    <p
      className={cn(
        "flex flex-wrap items-center gap-x-3 gap-y-1 text-xs",
        tone === "busy"
          ? "text-muted"
          : tone === "ready"
            ? "rounded-xl bg-selected px-3 py-2"
            : "rounded-xl bg-danger-soft px-3 py-2 text-danger-soft-foreground",
      )}
      role={tone === "trouble" ? "alert" : "status"}
      data-testid="ai-line"
      data-tone={tone}
    >
      <Spark className={cn("size-3.5", tone === "busy" && "animate-pulse text-accent")} />
      <span className="min-w-0">{text}</span>
      {actions.map((a) => (
        <button
          key={a.label}
          type="button"
          onClick={a.run}
          className="font-semibold underline pointer-coarse:min-h-11"
        >
          {a.label}
        </button>
      ))}
    </p>
  );
}

/** Whether a text has this number or detail as a whole: "18" is not in "180". */
const holds = (text: string, detail: string): boolean => {
  for (let at = text.indexOf(detail); at !== -1; at = text.indexOf(detail, at + 1))
    if (!/\d/.test(`${text[at - 1] ?? ""}${text[at + detail.length] ?? ""}`)) return true;
  return false;
};

/** What still needs a look. A number stays listed only while it is still wrong in the box. */
export function doubts(made: Made, text: string): { stray: string[]; lost: string[] } {
  return {
    stray: made.check.filter((c) => holds(text, c) && !holds(made.was, c)),
    lost: made.check.filter((c) => !holds(text, c) && holds(made.was, c)),
  };
}

/**
 * Under the box after something else wrote in it: where the words come from, the way back, and
 * everything a person should look at before pressing send (spec 09 §9.3a).
 */
export function AssistantNote({
  made,
  text,
  model,
  onBack,
}: {
  made: Made;
  text: string;
  model: string | null;
  onBack: () => void;
}) {
  const t = useTranslations("replies.ai");
  const locale = useLocale();
  const { stray, lost } = doubts(made, text);
  const list = (items: readonly string[]) =>
    new Intl.ListFormat(locale, { type: "conjunction" }).format(items);
  const language = made.to ? languageName(made.to, locale) : "";
  return (
    <div
      className="flex flex-col gap-1.5 rounded-xl bg-surface-secondary px-3 py-2 text-xs leading-snug"
      data-testid="ai-note"
    >
      <p className="flex flex-wrap items-start gap-x-2 gap-y-1">
        <Spark className="mt-0.5 size-3.5 text-accent" />
        <span className="min-w-40 flex-1 text-muted">
          {made.how === "translate"
            ? made.by === "device"
              ? t("byDevice", { language })
              : t("translatedBy", { model: model ?? "", language })
            : made.how === "draft"
              ? t("writtenBy", { model: model ?? "" })
              : t("changedBy", { model: model ?? "" })}
        </span>
        <button
          type="button"
          onClick={onBack}
          data-testid="ai-back"
          className="font-semibold text-foreground underline pointer-coarse:min-h-11"
        >
          {t("back")}
        </button>
      </p>
      {made.original ? (
        <p className="ps-5.5">
          <span className="text-muted">{t("youWrote")}</span>{" "}
          <span dir="auto" className="whitespace-pre-wrap wrap-anywhere" data-testid="ai-original">
            {made.original}
          </span>
        </p>
      ) : null}
      {stray.length > 0 ? (
        <p className="ps-5.5 font-semibold text-warning-soft-foreground" data-testid="ai-check">
          {made.how === "draft"
            ? t("notInFacts", { what: list(stray) })
            : t("different", { what: list(stray) })}
        </p>
      ) : null}
      {lost.length > 0 ? (
        <p className="ps-5.5 font-semibold text-warning-soft-foreground" data-testid="ai-lost">
          {t("lost", { what: list(lost) })}
        </p>
      ) : null}
      {made.open.length > 0 ? (
        <div className="ps-5.5" data-testid="ai-open-points">
          <p className="font-semibold">{t("openPoints")}</p>
          <ul className="list-disc ps-4 text-muted">
            {made.open.map((o) => (
              <li key={o} dir="auto">
                {o}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

/**
 * What a reply in the guest's language says, in the reader's own. Our own sentences exist in both,
 * so this needs no translator; a text from elsewhere is translated when somebody asks.
 */
export function Meaning({ text, onAsk }: { text: string | null; onAsk: (() => void) | null }) {
  const t = useTranslations("replies.ai");
  const locale = useLocale();
  const [shown, toggle] = useRemembered("pms.reply.meaning", true);
  if (text === null && onAsk === null) return null;
  const link = "font-semibold text-foreground underline pointer-coarse:min-h-11";
  if (text === null || !shown)
    return (
      <p className="text-xs">
        <button
          type="button"
          className={link}
          data-testid="meaning-show"
          onClick={() => {
            toggle(true);
            if (text === null) onAsk?.();
          }}
        >
          {t("meaningAsk", { language: languageName(locale, locale) })}
        </button>
      </p>
    );
  return (
    <div
      className="flex items-start gap-3 rounded-xl bg-surface-secondary px-3 py-2 text-xs leading-snug"
      data-testid="meaning"
    >
      <p className="min-w-0 flex-1 text-muted">
        <span className="font-semibold text-foreground">
          {t("meaning", { language: languageName(locale, locale) })}
        </span>{" "}
        <span dir="auto" className="whitespace-pre-wrap wrap-anywhere">
          {text.replace(/\n{2,}/g, "\n")}
        </span>
      </p>
      <button type="button" onClick={() => toggle(false)} className={link}>
        {t("hide")}
      </button>
    </div>
  );
}
