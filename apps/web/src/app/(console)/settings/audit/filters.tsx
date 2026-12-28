"use client";

import { useState, useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Button, Checkbox, Select } from "@/components/ui";
import { AREAS } from "@/lib/activity";
import { verifyAudit } from "./audit.actions";

/** Whose and which entries to show; each choice opens the log at its newest entry. */
export function ActivityFilters({
  who,
  area,
  opened,
  people,
  keys,
}: {
  who: string;
  area: string;
  opened: boolean;
  people: Array<{ id: string; name: string }>;
  keys: Array<{ id: string; name: string }>;
}) {
  const t = useTranslations("audit");
  const router = useRouter();
  const path = usePathname();
  const [busy, start] = useTransition();
  const go = (change: { who?: string; area?: string; opened?: boolean }) => {
    const next = { who, area, opened, ...change };
    const query = new URLSearchParams();
    if (next.who) query.set("who", next.who);
    if (next.area) query.set("area", next.area);
    if (next.opened) query.set("opened", "1");
    start(() => router.push(query.size > 0 ? `${path}?${query.toString()}` : path));
  };
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-3" aria-busy={busy}>
      <Select
        aria-label={t("who")}
        value={who}
        onChange={(v) => go({ who: v })}
        className="w-full sm:w-52"
        testId="activity-who"
      >
        <option value="">{t("everybody")}</option>
        {people.map((p) => (
          <option key={p.id} value={`user:${p.id}`}>
            {p.name}
          </option>
        ))}
        {keys.map((k) => (
          <option key={k.id} value={`key:${k.id}`}>
            {k.name}
          </option>
        ))}
        <option value="guest">{t("guests")}</option>
        <option value="system">{t("itself")}</option>
      </Select>
      <Select
        aria-label={t("what.label")}
        value={area}
        onChange={(v) => go({ area: v })}
        className="w-full sm:w-52"
        testId="activity-area"
      >
        <option value="">{t("areas.all")}</option>
        {Object.keys(AREAS).map((a) => (
          <option key={a} value={a}>
            {t(`areas.${a}`)}
          </option>
        ))}
      </Select>
      <Checkbox checked={opened} onChange={(on) => go({ opened: on })} testId="activity-opened">
        {t("opened")}
      </Checkbox>
    </div>
  );
}

/** Recomputes every entry's fingerprint: a changed or missing entry would show. */
export function CheckLog() {
  const t = useTranslations("audit");
  const [busy, start] = useTransition();
  const [found, setFound] = useState<Awaited<ReturnType<typeof verifyAudit>> | "failed" | null>(
    null,
  );
  const words =
    found === null
      ? null
      : found === "failed"
        ? t("checkFailed")
        : found.ok
          ? t("intact", { n: found.checked })
          : t("broken", { n: found.brokenAtSeq ?? 0 });
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm">
      <Button
        variant="outline"
        size="sm"
        disabled={busy}
        data-testid="check-log"
        onClick={() =>
          start(async () => {
            const answer = await verifyAudit().catch(() => "failed" as const);
            setFound(answer);
          })
        }
      >
        {t(busy ? "checking" : "check")}
      </Button>
      <span
        role="status"
        data-testid="log-checked"
        className={
          found !== null && found !== "failed" && found.ok
            ? "text-success-soft-foreground"
            : "text-danger"
        }
      >
        {words}
      </span>
    </div>
  );
}
