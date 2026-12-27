"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import type { CheckInSettings } from "@pms/core";
import { AUTHORITY_NAMES, fieldLabel, listed, type SayCheckIn } from "@/components/check-in-text";
import { Card } from "@/components/ui";
import { whoIsAsked } from "@/components/who-is-asked";
import type { Group } from "./setup-form";

/** What the switches mean for a guest, in the order of the guest's own form. */
export function AskedPanel({
  settings: s,
  groups,
  languages,
}: {
  settings: CheckInSettings;
  groups: readonly Group[];
  languages: Readonly<Record<string, string>>;
}) {
  const t = useTranslations("checkInSetup.asked");
  const say = useTranslations("checkIn") as unknown as SayCheckIn;
  const authorities = s.register ? groups.flatMap((g) => g.authority ?? []) : [];
  // where no law we know asks for more, the names are all there is
  const namesOnly = s.names && (authorities.length === 0 || groups.some((g) => !g.authority));
  const written = Object.entries(s.rules.texts).filter(([, text]) => text.trim());
  const steps: Array<{ title: string; text: ReactNode }> = [];
  if (s.arrival) steps.push({ title: say("steps.arrival"), text: t("arrival") });
  if (s.names || authorities.length > 0)
    steps.push({
      title: say("steps.guests"),
      text: (
        <>
          {authorities.map((a) => (
            <div key={a} className="mt-1 flex flex-col gap-1.5 not-first:mt-3" data-authority={a}>
              <p className="font-semibold text-foreground">{AUTHORITY_NAMES[a]}</p>
              {whoIsAsked(a).map((k) => (
                <p key={k.kind}>
                  <span className="font-semibold">{t(`${a}.${k.kind}`)}</span>{" "}
                  {listed(
                    k.fields.map((f) => fieldLabel(f, k.person, say)),
                    say("comma"),
                  )}
                </p>
              ))}
              {a === "ses" || a === "alloggiati" ? <p>{t(`note.${a}`)}</p> : null}
              <p>{say(`why.kept_${a}`)}</p>
            </div>
          ))}
          {namesOnly ? (
            <p className="mt-3 first:mt-0">
              {authorities.length > 0 ? t("namesElsewhere") : t("names")}
            </p>
          ) : null}
        </>
      ),
    });
  if (s.rules.ask)
    steps.push({
      title: say("steps.rules"),
      text:
        written.length > 0
          ? t("rules", { languages: written.map(([l]) => languages[l] ?? l).join(say("comma")) })
          : t("rulesNoText"),
    });
  return (
    <Card
      variant="secondary"
      title={t("title")}
      className="flex flex-col gap-4 lg:sticky lg:top-20"
      data-testid="asked-panel"
    >
      {steps.length === 0 ? (
        <p className="text-sm text-muted">{t("nothing")}</p>
      ) : (
        <ol className="flex flex-col gap-4 text-sm">
          {steps.map((step, i) => (
            <li key={step.title} className="flex gap-3">
              <span
                aria-hidden="true"
                className="grid size-6 shrink-0 place-items-center rounded-full bg-accent-soft text-xs font-bold text-accent-soft-foreground"
              >
                {i + 1}
              </span>
              <div className="min-w-0 flex-1">
                <p className="font-semibold">{step.title}</p>
                <div className="mt-0.5 text-[13px] leading-relaxed text-muted">{step.text}</div>
              </div>
            </li>
          ))}
        </ol>
      )}
      {steps.length > 0 ? (
        <div className="flex flex-col gap-1 border-t border-border pt-3 text-[13px] text-muted">
          <p>{t(s.holdCode ? "hold" : "noHold")}</p>
          {authorities.length > 0 ? <p>{say("why.noCopy")}</p> : null}
        </div>
      ) : null}
    </Card>
  );
}
