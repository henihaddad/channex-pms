"use client";

import { useRef } from "react";
import { useTranslations } from "next-intl";
import { Input } from "@/components/ui";
import type { SendPreset } from "./send-time";

/** A time to leave, already in words; `until` is a typed wall time at the property. */
export interface Leaving {
  preset: SendPreset | "";
  until: string;
  label: string;
}
export interface SendOption {
  preset: SendPreset;
  label: string;
}

/** The clock beside the send button: a few sensible times, or any other (spec 09 §9.3). */
export function SendLater({
  options,
  zone,
  onPick,
}: {
  options: readonly SendOption[];
  zone: string;
  onPick: (l: Leaving) => void;
}) {
  const t = useTranslations("replies");
  const box = useRef<HTMLDetailsElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const pick = (l: Leaving) => {
    if (box.current) box.current.open = false;
    onPick(l);
  };
  return (
    <details
      ref={box}
      className="relative"
      onKeyDown={(e) => {
        if (e.key === "Escape" && box.current?.open) {
          e.preventDefault();
          box.current.open = false;
          box.current.querySelector("summary")?.focus();
        }
      }}
    >
      <summary
        className="grid h-9.5 w-9.5 cursor-pointer pointer-coarse:h-11 pointer-coarse:w-11 list-none place-items-center rounded-full border border-border-control text-foreground hover:bg-default [&::-webkit-details-marker]:hidden"
        aria-label={t("later.open")}
        title={t("later.open")}
        data-testid="send-later"
      >
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 2" />
        </svg>
      </summary>
      <div className="absolute end-0 bottom-full z-30 mb-1.5 flex w-72 flex-col gap-2 rounded-2xl border border-border bg-surface p-3 shadow-float">
        <p className="text-xs font-semibold">
          {t("later.title")}{" "}
          <span className="font-normal text-muted">· {t("later.zone", { zone })}</span>
        </p>
        <div className="flex flex-col gap-1">
          {options.map((o) => (
            <button
              key={o.preset}
              type="button"
              onClick={() => pick({ preset: o.preset, until: "", label: o.label })}
              data-testid={`later-${o.preset}`}
              className="rounded-xl px-3 py-2 text-start text-sm font-medium hover:bg-default"
            >
              {o.label}
            </button>
          ))}
        </div>
        <div className="flex items-end gap-2 border-t border-border pt-2.5">
          <Input
            ref={input}
            type="datetime-local"
            aria-label={t("later.custom", { zone })}
            className="h-9 min-w-0 flex-1 text-xs"
          />
          <button
            type="button"
            className="h-9 rounded-full bg-default px-3 text-xs font-semibold hover:bg-border"
            onClick={() => {
              const v = input.current?.value ?? "";
              if (v === "") {
                input.current?.focus();
                return;
              }
              pick({ preset: "", until: v, label: v.replace("T", " ") });
            }}
          >
            {t("later.set")}
          </button>
        </div>
      </div>
    </details>
  );
}
