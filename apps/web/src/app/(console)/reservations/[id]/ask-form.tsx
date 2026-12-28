"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { Alert, Button, cn, Input, Label, Textarea } from "@/components/ui";
import type { Ask, StayRef } from "@/server/payment-links";
import { askForPaymentAction, previewAskAction } from "./payment-links.actions";

const box = "mt-0.5 h-4.5 w-4.5 shrink-0 rounded-md border border-border accent-accent";
const chip =
  "flex cursor-pointer items-start gap-3 rounded-control border border-border px-3 py-2.5 has-checked:border-accent has-checked:bg-selected has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent";

/**
 * Asking a guest for money (spec 10 §10.4c): everything that is open, or something of its own. The
 * message is shown as the guest will read it, in their language, and follows what is typed.
 */
export function AskForm({
  stay,
  currency,
  open,
  canWrite,
  text,
  language,
  remindAfter,
}: {
  stay: StayRef;
  currency: string;
  /** What is still open, written out; null when nothing is. */
  open: string | null;
  canWrite: boolean;
  text: string | null;
  language: { code: string; name: string };
  remindAfter: number;
}) {
  const t = useTranslations("payLinks");
  const id = useId();
  const [ask, setAsk] = useState<Ask>({
    all: open !== null,
    amount: "",
    label: "",
    addToBill: open === null,
    remind: true,
    note: "",
  });
  const [seen, setSeen] = useState<{ text: string } | { code: string } | null>(
    text === null ? null : { text },
  );
  const [tried, setTried] = useState(false);
  const [looking, look] = useTransition();
  const [busy, go] = useTransition();
  const [sending, setSending] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const turn = useRef(0);

  const change = (patch: Partial<Ask>) => {
    const next = { ...ask, ...patch };
    setAsk(next);
    clearTimeout(timer.current);
    const mine = ++turn.current;
    timer.current = setTimeout(() => {
      look(async () => {
        const r = await previewAskAction({ ...stay, ...next }).catch(() => null);
        // an answer to what was typed before is no answer to what is there now
        if (r && mine === turn.current) setSeen(r.ok ? { text: r.text } : { code: r.code });
      });
    }, 300);
  };
  const submit = (send: boolean) => {
    clearTimeout(timer.current);
    turn.current++;
    setSending(send);
    go(async () => {
      // it goes back to the reservation by itself when it worked
      const r = (await askForPaymentAction({ ...stay, ...ask, send }).catch(() => ({
        ok: false as const,
        code: "failed",
      }))) as { ok: true } | { ok: false; code: string } | undefined;
      if (r && !r.ok) {
        setTried(true);
        setSeen({ code: r.code });
      }
    });
  };

  const code = seen && "code" in seen ? seen.code : null;
  // an empty field is not a mistake until somebody presses the button
  const problem = code && (tried || (ask.amount !== "" && code !== "label")) ? code : null;
  const words = (key: string): string =>
    t.has(`problems.${key as "amount"}`)
      ? t(`problems.${key as "amount"}`, { amount: open ?? "" })
      : t("problems.failed");
  const atAmount = problem !== null && ["amount", "too_much", "nothing_due"].includes(problem);
  const atLabel = problem === "label";
  return (
    <form
      className="flex flex-col gap-4"
      data-testid="ask-form"
      onSubmit={(e) => {
        e.preventDefault();
        submit(canWrite);
      }}
    >
      <fieldset className="flex flex-col gap-2 text-sm">
        <legend className="sr-only">{t("ask")}</legend>
        <label className={cn(chip, open === null && "cursor-not-allowed opacity-60")}>
          <input
            type="radio"
            name={`${id}-what`}
            checked={ask.all}
            disabled={open === null}
            onChange={() => change({ all: true })}
            className="mt-0.5 size-4 accent-accent"
            data-testid="ask-all"
          />
          <span className="flex min-w-0 flex-1 flex-wrap justify-between gap-x-3">
            <span className="font-semibold">{t(open === null ? "nothingOpen" : "all")}</span>
            {open === null ? null : <span className="tabular-nums">{open}</span>}
          </span>
        </label>
        <label className={chip}>
          <input
            type="radio"
            name={`${id}-what`}
            checked={!ask.all}
            onChange={() => change({ all: false })}
            className="mt-0.5 size-4 accent-accent"
            data-testid="ask-other"
          />
          <span className="font-semibold">{t("other")}</span>
        </label>
      </fieldset>
      {ask.all ? null : (
        <div className="flex flex-col gap-3">
          <div className="grid gap-3 sm:grid-cols-[minmax(0,10rem)_minmax(0,1fr)]">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-amount`}>{t("amount", { currency })}</Label>
              <Input
                id={`${id}-amount`}
                inputMode="decimal"
                autoComplete="off"
                value={ask.amount}
                onChange={(e) => change({ amount: e.target.value })}
                aria-invalid={atAmount || undefined}
                aria-describedby={atAmount ? `${id}-problem` : undefined}
                data-testid="ask-amount"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-label`}>{t("label")}</Label>
              <Input
                id={`${id}-label`}
                dir="auto"
                maxLength={120}
                placeholder={t("labelExample")}
                value={ask.label}
                onChange={(e) => change({ label: e.target.value })}
                aria-invalid={atLabel || undefined}
                aria-describedby={atLabel ? `${id}-problem` : undefined}
                data-testid="ask-label"
              />
            </div>
          </div>
          <label className="flex items-start gap-3 text-sm">
            <input
              type="checkbox"
              checked={ask.addToBill}
              disabled={open === null}
              onChange={(e) => change({ addToBill: e.target.checked })}
              className={box}
              data-testid="ask-add"
            />
            <span>
              {t("addToBill")}
              {open === null ? null : (
                <span className="block text-[13px] text-muted">
                  {t("addToBillHint", { amount: open })}
                </span>
              )}
            </span>
          </label>
        </div>
      )}
      <label className="flex items-start gap-3 text-sm">
        <input
          type="checkbox"
          checked={ask.remind}
          onChange={(e) => change({ remind: e.target.checked })}
          className={box}
          data-testid="ask-remind"
        />
        <span>{t("remind", { days: remindAfter })}</span>
      </label>
      {canWrite ? (
        <>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-note`}>{t("note")}</Label>
            <Textarea
              id={`${id}-note`}
              rows={2}
              maxLength={600}
              value={ask.note}
              onChange={(e) => change({ note: e.target.value })}
              className="[unicode-bidi:plaintext]"
              data-testid="ask-note"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <p className="text-[13px] font-semibold text-muted">
              {t("preview", { language: language.name })}
            </p>
            <p
              className={cn(
                "rounded-2xl rounded-se-md bg-accent-soft px-4 py-3 text-sm leading-relaxed whitespace-pre-line text-accent-soft-foreground transition-opacity [overflow-wrap:anywhere]",
                looking && "opacity-60",
              )}
              dir="auto"
              lang={seen && "text" in seen ? language.code : undefined}
              aria-busy={looking || undefined}
              data-testid="ask-preview"
            >
              {seen && "text" in seen ? seen.text : t("previewEmpty")}
            </p>
          </div>
        </>
      ) : (
        <p className="text-[13px] text-muted" data-testid="ask-no-address">
          {t("noAddress")}
        </p>
      )}
      {problem ? (
        <Alert id={`${id}-problem`} data-testid="ask-problem" data-code={problem}>
          {words(problem)}
        </Alert>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {canWrite ? (
          <Button type="submit" disabled={busy} data-testid="ask-send">
            {busy && sending ? t("sending") : t("send")}
          </Button>
        ) : null}
        <Button
          type={canWrite ? "button" : "submit"}
          variant={canWrite ? "secondary" : "primary"}
          disabled={busy}
          onClick={canWrite ? () => submit(false) : undefined}
          data-testid="ask-link"
        >
          {busy && !sending ? t("making") : t("onlyLink")}
        </Button>
      </div>
    </form>
  );
}
