"use client";

import { useTranslations } from "next-intl";
import { addressLine } from "@pms/core";
import { cn } from "@/components/ui";
import type { WayThere } from "@/server/staff-ways";

/** A finger needs 44px: every control on this screen is at least that tall. */
export const TAP = "min-h-11";
export const FOCUS = "focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none";

const CODE = "font-display font-bold tracking-[0.12em] wrap-anywhere";

/** What opens the place for whoever works there, and what the office says beside it (OPS-17). */
export function GetIn({ ways }: { ways: readonly WayThere[] }) {
  const t = useTranslations("cleaner.door");
  if (ways.length === 0) return null;
  return (
    <section className="rounded-card bg-default p-3" data-testid="get-in">
      <h4 className="text-xs font-semibold">{t("title")}</h4>
      <ul className="mt-1 flex flex-col gap-2">
        {ways.map((w, i) => (
          <li key={i} className="flex flex-col gap-0.5">
            {w.code ? (
              <p className="flex flex-wrap items-baseline gap-x-2">
                <bdi dir="ltr" className={cn(CODE, "text-xl")} data-testid="staff-code">
                  {w.code}
                </bdi>
                <span className="text-xs text-muted">
                  {t(w.opens === "key_box" ? "keyBox" : w.ofRoom ? "room" : "front")}
                </span>
              </p>
            ) : null}
            {w.note ? (
              <p dir="auto" className="text-xs whitespace-pre-line">
                {w.note}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The next guest's code, which this clean puts on the door (OPS-16). */
export function NextCode({
  code,
  opens,
  arrives,
  state,
  onSet,
  onCannot,
}: {
  code: string;
  opens: WayThere["opens"];
  /** "Fri 2 Jan" */
  arrives: string;
  state: "open" | "set" | "cannot";
  onSet: (set: boolean) => void;
  onCannot: () => void;
}) {
  const t = useTranslations("cleaner.door");
  const box = opens === "key_box";
  return (
    <section
      className={cn(
        "flex flex-col gap-1 rounded-card border p-3",
        state === "set" ? "border-default bg-success-soft" : "border-accent bg-accent-soft",
      )}
      data-testid="next-code"
      data-state={state}
    >
      <h4 className="text-xs font-semibold">{t("next", { day: arrives })}</h4>
      <p className="text-xs">{t(box ? "setOnBox" : "setOnDoor")}</p>
      <bdi dir="ltr" className={cn(CODE, "self-start text-3xl")} data-testid="next-code-digits">
        {code}
      </bdi>
      {state === "cannot" ? (
        <p className="text-xs font-semibold">{t("officeKnows")}</p>
      ) : (
        <>
          <label className={cn(TAP, "flex cursor-pointer items-center gap-3 font-semibold")}>
            <input
              type="checkbox"
              checked={state === "set"}
              onChange={() => onSet(state !== "set")}
              data-testid="code-set"
              className="h-6 w-6 shrink-0 accent-accent"
            />
            {t(box ? "boxSet" : "doorSet")}
          </label>
          {state === "open" ? (
            <button
              type="button"
              onClick={onCannot}
              data-testid="code-cannot"
              className={cn(
                TAP,
                FOCUS,
                "self-start rounded-full text-xs font-semibold underline underline-offset-2",
              )}
            >
              {t("cannot")}
            </button>
          ) : null}
        </>
      )}
    </section>
  );
}

/** The way there, in whatever map the phone opens. */
export function Directions({
  address,
  dark = false,
}: {
  address: Record<string, string>;
  dark?: boolean;
}) {
  const t = useTranslations("cleaner");
  if (!address.city) return null;
  return (
    <a
      className={cn(
        TAP,
        "inline-flex items-center px-1 text-xs underline underline-offset-2 focus-visible:ring-2 focus-visible:outline-none",
        dark
          ? "text-background focus-visible:ring-background"
          : "font-semibold text-accent focus-visible:ring-accent",
      )}
      href={`https://maps.google.com/?q=${encodeURIComponent(addressLine(address, "en"))}`}
    >
      {t("navigate")}
    </a>
  );
}
