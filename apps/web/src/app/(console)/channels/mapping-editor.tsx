"use client";

import { useTranslations } from "next-intl";
import {
  coverageWarnings,
  type CoverageWarning,
  type MappingRow,
  type OurRatePlan,
  type Suggestion,
  type TheirRoom,
} from "@pms/core";
import { Alert, Select, TBody, THead, Table, Td, Th, Tr } from "@/components/ui";

/** The mapping screen (spec 07 §7.3): two panes, one row per rate plan, suggestions with confidence, coverage warnings live. */
export function MappingEditor({
  ours,
  theirs,
  suggestions,
  rows,
  onChange,
}: {
  ours: OurRatePlan[];
  theirs: TheirRoom[];
  suggestions: Suggestion[];
  rows: MappingRow[];
  onChange: (rows: MappingRow[]) => void;
}) {
  const t = useTranslations("channels.mapping");
  const warnings = coverageWarnings(ours, theirs, rows);
  const set = (ratePlanId: string, value: string) => {
    const others = rows.filter((r) => r.ratePlanId !== ratePlanId);
    if (!value) return onChange(others);
    const [roomCode, rateCode] = value.split("::");
    const rate = theirs.find((r) => r.code === roomCode)?.rates.find((x) => x.code === rateCode);
    onChange([
      ...others,
      {
        ratePlanId,
        roomCode: roomCode!,
        rateCode: rateCode!,
        ...(rate?.occupancy !== undefined ? { occupancy: rate.occupancy } : {}),
      },
    ]);
  };
  return (
    <div className="space-y-3" data-testid="mapping-editor">
      <Table cards="phone">
        <THead>
          <Tr className="hover:bg-transparent">
            <Th>{t("colOurs")}</Th>
            <Th>{t("colTheirs")}</Th>
            <Th>{t("colSuggestion")}</Th>
          </Tr>
        </THead>
        <TBody>
          {ours.map((rp) => {
            const row = rows.find((r) => r.ratePlanId === rp.id);
            const s = suggestions.find((x) => x.ratePlanId === rp.id);
            return (
              <Tr key={rp.id}>
                <Td card="title">
                  {rp.roomTypeTitle} · {rp.title}{" "}
                  <span className="text-xs text-muted">
                    {t("guests", { n: rp.occupancy })}
                    {rp.isDerived ? ` · ${t("derived")}` : ""}
                  </span>
                </Td>
                <Td card="wide">
                  <Select
                    value={row ? `${row.roomCode}::${row.rateCode}` : ""}
                    onChange={(v) => set(rp.id, v)}
                    data-testid={`map-${rp.id}`}
                    aria-label={`${t("colTheirs")}: ${rp.roomTypeTitle} · ${rp.title}`}
                  >
                    <option value="">{t("notMatched")}</option>
                    {theirs.map((room) =>
                      room.rates.map((rate) => (
                        <option
                          key={`${room.code}::${rate.code}`}
                          value={`${room.code}::${rate.code}`}
                        >
                          {room.title}, {rate.title}
                          {rate.occupancy ? ` (${t("guests", { n: rate.occupancy })})` : ""}
                        </option>
                      )),
                    )}
                  </Select>
                </Td>
                <Td
                  className="tabular-nums"
                  {...(s ? { label: t("colSuggestion") } : { card: "hide" })}
                >
                  {s ? t("match", { pct: Math.round(s.confidence * 100) }) : "—"}
                </Td>
              </Tr>
            );
          })}
        </TBody>
      </Table>
      {warnings.length > 0 ? (
        <CoverageWarnings warnings={warnings} />
      ) : (
        <p className="text-sm text-success-soft-foreground">{t("allMatched")}</p>
      )}
    </div>
  );
}

/** What the channel will not sell, or would sell without us knowing the room. */
export function CoverageWarnings({ warnings }: { warnings: readonly CoverageWarning[] }) {
  const t = useTranslations("channels.mapping");
  return (
    <Alert tone="warning" live={false} data-testid="coverage-warnings">
      <ul className="flex flex-col gap-1">
        {warnings.map((w) => (
          <li key={w.code + w.ref}>{t(`warning.${w.code}`, w.values)}</li>
        ))}
      </ul>
    </Alert>
  );
}
