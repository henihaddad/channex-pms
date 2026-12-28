"use client";

import { useEffect, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { cn } from "@/components/ui";

/** Long enough to type it into a lock's app, short enough not to stand on a screen all day. */
const OPEN_MS = 60_000;

const small =
  "text-xs font-semibold text-accent hover:underline disabled:opacity-60 pointer-coarse:min-h-11";

/** Copy what is shown, and say so for a moment. */
export function CopyCode({ code }: { code: string }) {
  const t = useTranslations("doors");
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2_000);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <button
      type="button"
      className={small}
      onClick={() => {
        void navigator.clipboard.writeText(code).then(
          () => setCopied(true),
          () => undefined,
        );
      }}
    >
      <span aria-live="polite">{copied ? t("copied") : t("copy")}</span>
    </button>
  );
}

/**
 * A door code as it stands on a page: covered until somebody asks for it, which goes on the
 * record (spec 08 §8.2), and covered again after a minute.
 */
export function CoveredCode({
  masked,
  read,
  what,
  big = false,
}: {
  masked: string;
  /** Left out where the person may not see it. */
  read: (() => Promise<string>) | null;
  /** Whose code, or of which door, for whoever hears the page. */
  what: string;
  big?: boolean;
}) {
  const t = useTranslations("doors");
  const [code, setCode] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [pending, start] = useTransition();
  useEffect(() => {
    if (code === null) return;
    const timer = setTimeout(() => setCode(null), OPEN_MS);
    return () => clearTimeout(timer);
  }, [code]);
  const look = (): void =>
    start(async () => {
      setFailed(false);
      try {
        setCode((await read?.()) ?? null);
      } catch {
        setFailed(true);
      }
    });
  return (
    <span
      className="inline-flex max-w-full flex-wrap items-baseline gap-x-3 gap-y-0.5"
      data-testid="covered-code"
      data-open={code !== null}
    >
      <bdi
        dir="ltr"
        className={cn(
          "min-w-0 wrap-anywhere tabular-nums",
          big ? "font-display text-2xl font-bold tracking-tight" : "text-sm font-bold",
        )}
      >
        {code ?? (
          <>
            <span aria-hidden="true">{masked}</span>
            <span className="sr-only">
              {t("covered", { end: masked.replace(/^•+/, "") || "•" })}
            </span>
          </>
        )}
      </bdi>
      {read === null ? null : code === null ? (
        <button
          type="button"
          className={small}
          disabled={pending}
          onClick={look}
          aria-label={t("showOf", { what })}
          data-testid="show-code"
        >
          {t("show")}
        </button>
      ) : (
        <>
          <CopyCode code={code} />
          <button type="button" className={small} onClick={() => setCode(null)}>
            {t("hide")}
          </button>
        </>
      )}
      {failed ? (
        <span role="alert" className="basis-full text-xs text-danger">
          {t("failed")}
        </span>
      ) : null}
    </span>
  );
}
