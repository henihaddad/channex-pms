"use client";

import { useActionState, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import type { FilledPiece } from "@pms/core";
import { May, ReadOnly } from "@/components/doors";
import { FilledText } from "@/components/filled-text";
import Link from "@/components/link";
import { VARIABLE_GROUPS, variableWords, type SayWords } from "@/components/message-words";
import { Alert, cn, Description, Input, Label, Select, SubmitButton } from "@/components/ui";
import { controlClasses } from "@/components/ui/controls";
import { submitKept } from "@/lib/submit-kept";
import type { MessageGap } from "@/server/message-library";
import { Gaps } from "../automation/ready/gaps";
import { saveTemplateAction, type TemplateState } from "../inbox.actions";
import { previewTemplateAction } from "../messages.actions";

export interface Draft {
  id: string | null;
  name: string;
  category: string;
  locale: string;
  body: string;
  channelScope: readonly string[] | null;
}

interface Seen {
  pieces: readonly FilledPiece[];
  gaps: MessageGap[];
  promotional: boolean;
}

/** How long somebody has to stop typing before the preview follows. */
const PAUSE_MS = 350;

/**
 * One text (spec 09 §9.3): what is typed on one side, what a guest of a listing reads on the
 * other. Values are put in by a button, so nobody has to know how a variable is spelled.
 */
export function TemplateEditor({
  draft,
  first,
  listings,
  languages,
  channels,
}: {
  draft: Draft;
  /** What the saved text looks like, so that the page does not open on an empty box. */
  first: Seen & { listing: { id: string; title: string } | null };
  listings: Array<{ id: string; title: string }>;
  languages: Array<{ code: string; name: string }>;
  channels: Array<{ code: string; name: string }>;
}) {
  const t = useTranslations("templateEditor");
  const words = useTranslations("messageWords") as unknown as SayWords;
  const box = useRef<HTMLTextAreaElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const asked = useRef(0);
  const [state, save, saving] = useActionState<TemplateState, FormData>(saveTemplateAction, {});
  // kept here, not by the form: a text that could not be saved must not lose its name
  const [name, setName] = useState(draft.name);
  const [category, setCategory] = useState(draft.category);
  const [scope, setScope] = useState<readonly string[]>(draft.channelScope ?? []);
  const [body, setBody] = useState(draft.body);
  const [language, setLanguage] = useState(draft.locale);
  const [listing, setListing] = useState(first.listing?.id ?? "");
  const [seen, setSeen] = useState<Seen>(first);
  const [looking, setLooking] = useState(false);

  const look = (next: { body: string; language: string; listing: string }, wait: number) => {
    if (timer.current) clearTimeout(timer.current);
    const mine = ++asked.current;
    timer.current = setTimeout(() => {
      setLooking(true);
      previewTemplateAction({ ...next, listing: next.listing || null })
        .then((p) => {
          if (mine === asked.current) setSeen(p);
        })
        // the text is safe in the box; the next keystroke asks again
        .catch(() => undefined)
        .finally(() => {
          if (mine === asked.current) setLooking(false);
        });
    }, wait);
  };
  const write = (text: string) => {
    setBody(text);
    look({ body: text, language, listing }, PAUSE_MS);
  };
  /** Puts words where the caret is; with something marked, `wrap` goes around it. */
  const put = (before: string, after = "") => {
    const el = box.current;
    if (!el) return;
    const { selectionStart: from, selectionEnd: to } = el;
    const marked = body.slice(from, to);
    write(body.slice(0, from) + before + (after ? marked + after : "") + body.slice(to));
    const caret = from + before.length + (after ? marked.length : 0);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(caret, caret);
    });
  };

  return (
    <form
      action={save}
      onSubmit={submitKept(save)}
      className="flex flex-col gap-5"
      data-testid="template-form"
    >
      {draft.id ? <input type="hidden" name="id" value={draft.id} /> : null}
      <ReadOnly unless="template:manage">
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="template-name">{t("name")}</Label>
            <Input
              id="template-name"
              name="name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              maxLength={120}
              dir="auto"
              aria-describedby="template-name-hint"
            />
            <Description id="template-name-hint">{t("nameHint")}</Description>
          </div>
          <Select
            label={t("language")}
            name="locale"
            value={language}
            onChange={(v) => {
              setLanguage(v);
              look({ body, language: v, listing }, 0);
            }}
            options={languages.map((l) => ({ value: l.code, label: l.name }))}
            testId="template-language"
          />
        </div>

        <div className="flex flex-col gap-2">
          <Label htmlFor="template-body">{t("body")}</Label>
          <textarea
            id="template-body"
            ref={box}
            name="body"
            value={body}
            onChange={(e) => write(e.target.value)}
            rows={11}
            required
            dir="auto"
            className={cn(
              controlClasses,
              "min-h-56 py-2.5 leading-relaxed [unicode-bidi:plaintext]",
            )}
            data-testid="template-body"
          />
          <May do="template:manage">
            <details
              className="group rounded-card border border-border"
              data-testid="template-values"
            >
              <summary className="cursor-pointer rounded-card px-4 py-2.5 text-sm font-semibold">
                {t("values")}
              </summary>
              <div className="flex flex-col gap-3 border-t border-border px-4 py-3">
                {VARIABLE_GROUPS.map((g) => (
                  <div key={g.group} role="group" aria-label={words(`groups.${g.group}`)}>
                    <p className="mb-1.5 text-xs font-semibold text-muted">
                      {words(`groups.${g.group}`)}
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {g.variables.map((v) => (
                        <button
                          key={v}
                          type="button"
                          onClick={() => put(`{{${v}}}`)}
                          data-variable={v}
                          className="rounded-full border border-border bg-surface px-3 py-1 text-xs font-medium hover:bg-default pointer-coarse:py-2"
                        >
                          {variableWords(v, words)}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
                <div className="border-t border-border pt-3">
                  <button
                    type="button"
                    onClick={() => put("[[ ", " ]]")}
                    data-testid="optional-part"
                    className="rounded-full border border-border bg-surface px-3 py-1 text-xs font-medium hover:bg-default pointer-coarse:py-2"
                  >
                    {t("optional")}
                  </button>
                  <p className="mt-1.5 text-xs leading-relaxed text-muted">
                    {t("optionalHint", { open: "[[", close: "]]" })}
                  </p>
                </div>
              </div>
            </details>
          </May>
        </div>
      </ReadOnly>

      <section
        className="flex flex-col gap-3 rounded-card border border-border p-4"
        aria-labelledby="template-seen"
      >
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h3 id="template-seen" className="text-sm font-semibold">
            {t("preview")}
          </h3>
          {listings.length > 1 ? (
            <Select
              aria-label={t("previewAt")}
              size="sm"
              value={listing}
              onChange={(v) => {
                setListing(v);
                look({ body, language, listing: v }, 0);
              }}
              options={listings.map((l) => ({ value: l.id, label: l.title }))}
              testId="template-listing"
              className="min-w-44"
            />
          ) : null}
        </div>
        <div aria-busy={looking || undefined}>
          {body.trim() === "" ? (
            <p className="text-sm text-muted">{t("previewEmpty")}</p>
          ) : (
            <FilledText pieces={seen.pieces} t={words} testId="template-preview" />
          )}
        </div>
        <Gaps gaps={seen.gaps} t={words} />
        {seen.promotional ? (
          <Alert tone="warning" live={false} data-testid="promo-hint">
            {t("promotional")}
          </Alert>
        ) : null}
      </section>

      <ReadOnly unless="template:manage" quiet>
        <details className="rounded-card border border-border" open={Boolean(draft.channelScope)}>
          <summary className="cursor-pointer rounded-card px-4 py-2.5 text-sm font-semibold">
            {t("more")}
          </summary>
          <div className="flex flex-col gap-4 border-t border-border px-4 py-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="template-category">{t("category")}</Label>
              <Input
                id="template-category"
                name="category"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                required
                maxLength={60}
                dir="auto"
                aria-describedby="template-category-hint"
              />
              <Description id="template-category-hint">{t("categoryHint")}</Description>
            </div>
            <fieldset>
              <legend className="mb-2 text-sm font-semibold">{t("channels")}</legend>
              <div className="flex flex-wrap gap-x-5 gap-y-2">
                {channels.map((c) => (
                  <label key={c.code} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      name="channelScope"
                      value={c.code}
                      checked={scope.includes(c.code)}
                      onChange={(e) =>
                        setScope(
                          e.target.checked ? [...scope, c.code] : scope.filter((x) => x !== c.code),
                        )
                      }
                      className="h-4.5 w-4.5 shrink-0 rounded-md border-border accent-accent"
                    />
                    {c.name}
                  </label>
                ))}
              </div>
              <p className="mt-1.5 text-xs text-muted">{t("channelsHint")}</p>
            </fieldset>
          </div>
        </details>
      </ReadOnly>

      {state.problem ? (
        <Alert data-testid="template-problem">
          {t(state.problem)}{" "}
          <Link
            href={`/inbox/templates?edit=${state.id ?? ""}`}
            className="font-semibold underline"
          >
            {t("openIt")}
          </Link>
        </Alert>
      ) : null}
      <May do="template:manage">
        <div>
          <SubmitButton testId="save-template" disabled={saving}>
            {t("save")}
            {saving ? "…" : ""}
          </SubmitButton>
        </div>
      </May>
    </form>
  );
}
