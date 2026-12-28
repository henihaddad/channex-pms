"use client";

import { useTranslations } from "next-intl";
import { Card, Chip, Switch } from "@/components/ui";
import type { AutomaticPage } from "@/server/automatic";

/** AUTO-6: places where nothing goes out by itself, for a flood, a new lock or a guest in trouble. */
export function Stops({
  places,
  may,
  onStop,
}: {
  places: AutomaticPage["answers"];
  may: boolean;
  onStop: (place: AutomaticPage["answers"][number], stop: boolean) => void;
}) {
  const t = useTranslations("automatic.stops");
  const stopped = places.filter((p) => p.killSwitch).length;
  return (
    <Card>
      {/* rarely used, and it must be findable: folded, open while something is stopped */}
      <details open={stopped > 0} data-testid="kill-switches">
        <summary className="flex cursor-pointer items-center justify-between gap-3 pointer-coarse:min-h-11">
          <span className="font-display text-base font-bold">{t("title")}</span>
          <Chip size="sm" color={stopped > 0 ? "danger" : "default"}>
            {t("count", { n: stopped })}
          </Chip>
        </summary>
        <p className="mt-1 mb-2 text-sm text-muted">{t("lead")}</p>
        <ul className="divide-y divide-border">
          {places.map((p) => (
            <li key={p.id} data-testid="kill-switch" data-on={p.killSwitch ? "1" : "0"}>
              <Switch
                checked={!p.killSwitch}
                onChange={(on) => onStop(p, !on)}
                disabled={!may}
                testId="place-sends"
              >
                <bdi>{p.title}</bdi>
                {p.killSwitch ? (
                  <span className="block text-xs text-danger-soft-foreground">{t("stopped")}</span>
                ) : null}
              </Switch>
            </li>
          ))}
        </ul>
      </details>
    </Card>
  );
}
