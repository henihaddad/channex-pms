"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { SIGNATURE_BOX } from "@pms/core";
import { buttonClasses, FieldError, Input, SubmitButton } from "@/components/ui";
import { signRulesAction } from "./check-in.actions";

/** Long enough for any name; a scribble that never ends stops growing. */
const LONGEST = 28_000;

/**
 * A box to sign in with a finger, a pen or the mouse. It is never the only way: the typed name
 * under it counts as the signature, for whoever cannot draw one.
 */
function SignaturePad() {
  const t = useTranslations("checkIn");
  const [path, setPath] = useState("");
  const last = useRef<{ x: number; y: number } | null>(null);
  const point = (e: React.PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const within = (v: number, max: number) => Math.round(Math.min(Math.max(v, 0), 1) * max);
    return {
      x: within((e.clientX - box.left) / box.width, SIGNATURE_BOX.width),
      y: within((e.clientY - box.top) / box.height, SIGNATURE_BOX.height),
    };
  };
  const end = () => {
    last.current = null;
  };
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-3">
        <span id="signature-label" className="text-sm font-semibold">
          {t("rules.draw")}
        </span>
        <button
          type="button"
          onClick={() => setPath("")}
          disabled={path === ""}
          className={buttonClasses("ghost", "sm")}
        >
          {t("rules.clear")}
        </button>
      </div>
      <svg
        viewBox={`0 0 ${SIGNATURE_BOX.width} ${SIGNATURE_BOX.height}`}
        role="img"
        aria-labelledby="signature-label"
        aria-describedby="signature-hint"
        data-testid="signature-pad"
        className="w-full cursor-crosshair touch-none rounded-control border border-dashed border-border-control bg-surface-secondary"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          const p = point(e);
          last.current = p;
          setPath((d) => (d.length < LONGEST ? `${d}M${p.x} ${p.y}` : d));
        }}
        onPointerMove={(e) => {
          if (!last.current) return;
          const p = point(e);
          if (Math.hypot(p.x - last.current.x, p.y - last.current.y) < 3) return;
          last.current = p;
          setPath((d) => (d.length < LONGEST ? `${d}L${p.x} ${p.y}` : d));
        }}
        onPointerUp={end}
        onPointerCancel={end}
      >
        <line
          x1="40"
          x2={SIGNATURE_BOX.width - 40}
          y1="160"
          y2="160"
          stroke="currentColor"
          className="text-border-control"
        />
        <path
          d={path || "M0 0"}
          fill="none"
          stroke="currentColor"
          strokeWidth="4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <input type="hidden" name="signature" value={path} />
      <p id="signature-hint" className="text-xs text-muted">
        {t("rules.drawHint")}
      </p>
    </div>
  );
}

/** The guest agrees to the rules they have just read. */
export function RulesForm({
  language,
  hash,
  signer,
  draw,
  problem,
}: {
  /** The language the text was read in. */
  language: string;
  /** Of the words on the page: other words would need another signature. */
  hash: string;
  signer: string;
  draw: boolean;
  problem: boolean;
}) {
  const t = useTranslations("checkIn");
  const [missing, setMissing] = useState({ agree: problem, signer: false });
  return (
    <form
      action={signRulesAction}
      noValidate
      className="flex flex-col gap-5 border-t border-border pt-5"
      data-testid="rules-form"
      onSubmit={(e) => {
        const fd = new FormData(e.currentTarget);
        const name = fd.get("signer");
        const now = {
          agree: !fd.has("agree"),
          signer: typeof name !== "string" || [...name.matchAll(/\p{L}/gu)].length < 2,
        };
        setMissing(now);
        if (!now.agree && !now.signer) return;
        e.preventDefault();
        document.getElementById(now.agree ? "agree" : "signer")?.focus();
      }}
    >
      <input type="hidden" name="step" value="rules" />
      <input type="hidden" name="language" value={language} />
      <input type="hidden" name="hash" value={hash} />
      <div className="flex flex-col gap-1">
        <label className="flex items-start gap-2.5 text-sm font-medium">
          <input
            id="agree"
            type="checkbox"
            name="agree"
            aria-invalid={missing.agree ? true : undefined}
            aria-describedby={missing.agree ? "agree-err" : undefined}
            onChange={() => setMissing((m) => ({ ...m, agree: false }))}
            className="mt-0.5 size-4.5 shrink-0 rounded-md border-border accent-accent"
          />
          {t("rules.agree")}
        </label>
        {missing.agree ? <FieldError id="agree-err">{t("rules.agreeMissing")}</FieldError> : null}
      </div>
      {draw ? <SignaturePad /> : null}
      <div className="flex flex-col gap-1.5">
        <label htmlFor="signer" className="text-sm font-semibold">
          {t("rules.signer")}
        </label>
        <Input
          id="signer"
          name="signer"
          dir="auto"
          autoComplete="name"
          defaultValue={signer}
          aria-invalid={missing.signer ? true : undefined}
          aria-describedby={missing.signer ? "signer-err" : undefined}
          className="h-11 text-base sm:max-w-sm sm:text-sm"
        />
        {missing.signer ? <FieldError id="signer-err">{t("problems.name")}</FieldError> : null}
      </div>
      <SubmitButton
        size="lg"
        className="self-start max-sm:w-full"
        testId="sign-rules"
        pendingLabel={t("rules.signing")}
      >
        {t("rules.sign")}
      </SubmitButton>
    </form>
  );
}
