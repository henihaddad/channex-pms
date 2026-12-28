"use client";

import { useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { Money, startingPrice, type RailBreach, type UnreadLine } from "@pms/core";
import {
  Alert,
  Button,
  Card,
  Select,
  TBody,
  THead,
  Table,
  Td,
  Textarea,
  Th,
  Tr,
  buttonClasses,
} from "@/components/ui";
import { day, dayInText, exactMoney, exactPercent } from "@/lib/format";
import { listWords } from "@/lib/nights";
import { undoOperations } from "@/lib/undo";
import type { RateFileAnswer, Some } from "@/server/rate-file";
import { importRatesAction, matchListingsAction } from "./pricing.actions";

/** What somebody decided over what they were shown: their limits, and prices set by hand. */
type Said = { override: boolean; replaceHeld: boolean };
const NOTHING_SAID: Said = { override: false, replaceHeld: false };

/** What the form is showing: the lines somebody gave it, and what came of them. */
type Stage =
  | { at: "file" }
  | { at: "seen"; answer: RateFileAnswer }
  | { at: "written"; answer: RateFileAnswer; undo: "open" | "done" | "refused" };

/**
 * Prices from a file (spec 06 §6.7): read, show what would change, and only then write it (BULK-1).
 * Whatever is altered after that starts again: nothing is written that was not shown first.
 */
export function ImportForm({
  propertyId,
  currency,
  ratePlans,
}: {
  propertyId: string;
  currency: string;
  ratePlans: ReadonlyArray<{ id: string; title: string }>;
}) {
  const t = useTranslations("pricing.import");
  const router = useRouter();
  const [csv, setCsv] = useState("");
  const [said, setSaid] = useState(NOTHING_SAID);
  const [stage, setStage] = useState<Stage>({ at: "file" });
  const [doing, setDoing] = useState<"look" | "write" | "match" | "undo" | null>(null);
  const [pending, start] = useTransition();
  const working = (what: typeof doing) => pending && doing === what;

  const change = (text: string) => {
    setCsv(text);
    setSaid(NOTHING_SAID);
    setStage({ at: "file" });
  };
  const send = (how: Said, apply: boolean) => {
    const fd = new FormData();
    fd.set("propertyId", propertyId);
    fd.set("csv", csv);
    if (how.override) fd.set("override", "on");
    if (how.replaceHeld) fd.set("replaceHeld", "on");
    if (apply) fd.set("apply", "1");
    return importRatesAction(fd);
  };
  const look = (how = said) => {
    setSaid(how);
    setDoing("look");
    start(async () => setStage({ at: "seen", answer: await send(how, false) }));
  };
  const write = () => {
    setDoing("write");
    start(async () => {
      const answer = await send(said, true);
      setStage(answer.undoId ? { at: "written", answer, undo: "open" } : { at: "seen", answer });
    });
  };
  const match = (fd: FormData) => {
    setDoing("match");
    start(async () => {
      await matchListingsAction(fd);
      setStage({ at: "seen", answer: await send(said, false) });
    });
  };
  const undo = (id: string, answer: RateFileAnswer) => {
    setDoing("undo");
    start(async () => {
      const ok = await undoOperations([{ id, propertyId }]);
      setStage({ at: "written", answer, undo: ok ? "done" : "refused" });
      router.refresh();
    });
  };

  const sample = `date,price\n${new Date().toISOString().slice(0, 10)},${Money.of(startingPrice(currency), currency).toDecimalString()}`;
  return (
    <Card title={t("title")} description={t("intro", { currency })}>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <label className={buttonClasses("secondary", "md", "cursor-pointer focus-within:ring-2")}>
            {t("choose")}
            <input
              type="file"
              accept=".csv,.txt,text/csv,text/plain"
              className="sr-only"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void file.text().then(change);
                // the same file again, once it is corrected, is a new choice
                e.target.value = "";
              }}
              data-testid="import-file"
            />
          </label>
          <span className="text-sm text-muted">{t("paste")}</span>
        </div>
        <Textarea
          value={csv}
          onChange={(e) => change(e.target.value)}
          rows={6}
          placeholder={sample}
          dir="ltr"
          className="font-mono text-xs"
          data-testid="import-csv"
          aria-label={t("lines")}
          spellCheck={false}
        />
        {stage.at === "file" ? (
          <div>
            <Button
              type="button"
              onClick={() => look()}
              disabled={pending || csv.trim() === ""}
              data-testid="dry-run-import"
            >
              {working("look") ? t("looking") : t("look")}
            </Button>
          </div>
        ) : null}
      </div>

      {stage.at === "seen" ? (
        <div
          className="mt-5 flex flex-col gap-4 border-t border-border pt-5"
          data-testid="import-result"
        >
          <Unreadable answer={stage.answer} currency={currency} />
          {stage.answer.unmatched.length > 0 ? (
            <Unmatched
              listings={stage.answer.unmatched}
              ratePlans={ratePlans}
              propertyId={propertyId}
              onMatch={match}
              saving={working("match")}
            />
          ) : null}
          <Changes answer={stage.answer} currency={currency} manyPlans={ratePlans.length > 1} />
          <Limits
            refused={stage.answer.refused}
            overridden={stage.answer.overridden}
            currency={currency}
            override={said.override}
            disabled={pending}
            onOverride={(override) => look({ ...said, override })}
          />
          <ByHand
            answer={stage.answer}
            replace={said.replaceHeld}
            disabled={pending}
            onReplace={(replaceHeld) => look({ ...said, replaceHeld })}
          />
          {stage.answer.outside > 0 ? (
            <p className="text-xs text-muted" data-testid="import-outside">
              {t("outside", { n: stage.answer.outside })}
            </p>
          ) : null}
          {stage.answer.changes.count > 0 ? (
            <div>
              <Button
                type="button"
                variant="primary"
                onClick={write}
                disabled={pending}
                data-testid="apply-import"
              >
                {working("write") ? t("writing") : t("write", { n: stage.answer.changes.count })}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {stage.at === "written" ? (
        <div className="mt-5" data-testid="import-result">
          {stage.undo === "open" ? (
            <Alert tone="success" title={t("written", { n: stage.answer.changes.count })}>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="mt-2"
                disabled={pending}
                onClick={() => undo(stage.answer.undoId!, stage.answer)}
                data-testid="undo-import"
              >
                {working("undo") ? t("undoing") : t("undo")}
              </Button>
            </Alert>
          ) : (
            <Alert tone={stage.undo === "done" ? "success" : "error"}>
              {t(stage.undo === "done" ? "undone" : "notUndone")}
            </Alert>
          )}
        </div>
      ) : null}
    </Card>
  );
}

/** A file that cannot be read at all, and the lines of one that can. */
function Unreadable({ answer, currency }: { answer: RateFileAnswer; currency: string }) {
  const t = useTranslations("pricing.import");
  const locale = useLocale();
  if (answer.problems.length > 0)
    return (
      <Alert tone="error" live={false} data-testid="parse-errors">
        {answer.problems.map((p) => (
          <p key={p}>{t(`problem.${p}`)}</p>
        ))}
      </Alert>
    );
  const words = (l: UnreadLine) =>
    l.text === "" && (l.problem === "date" || l.problem === "price")
      ? t(`unread.no_${l.problem}`, { line: l.line })
      : t(`unread.${l.problem}`, {
          line: l.line,
          text: l.text,
          currency,
          one: l.couldBe ? dayInText(l.couldBe[0], locale) : "",
          other: l.couldBe ? dayInText(l.couldBe[1], locale) : "",
        });
  return (
    <>
      <p className="text-xs text-muted">
        {t("columns", {
          list: listWords(
            answer.columns.map((name) => t("quoted", { name })),
            locale,
          ),
        })}{" "}
        {answer.matched
          .filter((m) => m.listing !== m.plan)
          .map((m) => t("goesTo", { listing: m.listing, plan: m.plan }))
          .join(" ")}
      </p>
      {answer.unread.count > 0 ? (
        <Alert
          tone="warning"
          live={false}
          title={t("unread.title", { n: answer.unread.count })}
          data-testid="parse-errors"
        >
          <FirstOf list={answer.unread}>
            {answer.unread.first.map((l) => (
              <li key={l.line}>{words(l)}</li>
            ))}
          </FirstOf>
        </Alert>
      ) : null}
    </>
  );
}

/** Lines of a list that may go on: "and 12 more". */
function FirstOf<T>({ list, children }: { list: Some<T>; children: ReactNode }) {
  const t = useTranslations("pricing.import");
  const more = list.count - list.first.length;
  return (
    <ul className="flex flex-col gap-0.5">
      {children}
      {more > 0 ? <li>{t("more", { n: more })}</li> : null}
    </ul>
  );
}

function Changes({
  answer,
  currency,
  manyPlans,
}: {
  answer: RateFileAnswer;
  currency: string;
  manyPlans: boolean;
}) {
  const t = useTranslations("pricing.import");
  const locale = useLocale();
  const { count, first } = answer.changes;
  const read = count + answer.refused.count + answer.held + answer.outside;
  const others = answer.refused.count + answer.held > 0;
  if (answer.problems.length > 0 || (read === 0 && answer.unmatched.length > 0)) return null;
  const terms = (v: { rate?: number; minStay?: number }, other: { minStay?: number }) =>
    [
      v.rate === undefined ? "—" : exactMoney(v.rate, currency, locale),
      v.minStay === other.minStay ? null : t("minStay", { n: v.minStay ?? 1 }),
    ]
      .filter(Boolean)
      .join(" · ");
  return (
    <div data-testid="import-changes">
      <p className="font-semibold" role="status" data-testid="import-cells">
        {count > 0 ? t("changes", { n: count }) : t(others ? "nothingYet" : "nothing")}
      </p>
      {first.length > 0 ? (
        <div className="mt-2">
          <Table dense data-testid="import-samples">
            <THead>
              <Tr>
                <Th>{t("night")}</Th>
                <Th>{t("now")}</Th>
                <Th>{t("next")}</Th>
              </Tr>
            </THead>
            <TBody>
              {first.map((x) => (
                <Tr key={`${x.plan} ${x.date}`}>
                  <Td>
                    {day(x.date, locale)}
                    {manyPlans ? <span className="block text-xs text-muted">{x.plan}</span> : null}
                  </Td>
                  <Td className="text-muted tabular-nums">{terms(x.before, x.after)}</Td>
                  <Td className="font-semibold tabular-nums">{terms(x.after, x.before)}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
          {count > first.length ? (
            <p className="mt-1 text-xs text-muted">{t("more", { n: count - first.length })}</p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** Prices outside the host's limits: refused with the reason, or written because they said so (YR-2). */
function Limits({
  refused,
  overridden,
  currency,
  override,
  disabled,
  onOverride,
}: {
  refused: RateFileAnswer["refused"];
  overridden: number;
  currency: string;
  override: boolean;
  disabled: boolean;
  onOverride: (on: boolean) => void;
}) {
  const t = useTranslations("pricing.import");
  const locale = useLocale();
  if (refused.count === 0 && !override) return null;
  const why = (r: RailBreach): string =>
    r.kind === "negative"
      ? t("why.negative")
      : r.kind === "move"
        ? t("why.move", {
            move: exactPercent(r.moveBps, locale),
            limit: exactPercent(r.limitBps, locale),
          })
        : t(`why.${r.kind}`, { limit: exactMoney(r.limitMinor, currency, locale) });
  return (
    <Alert
      tone="warning"
      live={false}
      title={override ? t("overridden", { n: overridden }) : t("refused", { n: refused.count })}
      data-testid="import-refused"
    >
      {override ? null : (
        <FirstOf list={refused}>
          {refused.first.map(({ row, reason }) => (
            <li key={`${row.listingRef} ${row.date}`}>
              {day(row.date, locale)} · {exactMoney(row.priceMinor, currency, locale)} ·{" "}
              {why(reason)}
            </li>
          ))}
        </FirstOf>
      )}
      <Say checked={override} disabled={disabled} onSay={onOverride} testId="import-override">
        {t("override")}
      </Say>
    </Alert>
  );
}

/** Nights somebody priced by hand a short while ago: theirs, unless they say the file wins (YR-5). */
function ByHand({
  answer,
  replace,
  disabled,
  onReplace,
}: {
  answer: RateFileAnswer;
  replace: boolean;
  disabled: boolean;
  onReplace: (on: boolean) => void;
}) {
  const t = useTranslations("pricing.import");
  if (answer.held === 0 && !replace) return null;
  return (
    <Alert
      tone="info"
      live={false}
      title={replace ? t("replaced", { n: answer.replaced }) : t("held", { n: answer.held })}
      data-testid="import-held"
    >
      <Say checked={replace} disabled={disabled} onSay={onReplace} testId="import-replace">
        {t("replace")}
      </Say>
    </Alert>
  );
}

/** What the person decides over what they were shown: the answer above is read again at once. */
function Say({
  checked,
  disabled,
  onSay,
  testId,
  children,
}: {
  checked: boolean;
  disabled: boolean;
  onSay: (on: boolean) => void;
  testId: string;
  children: ReactNode;
}) {
  return (
    <label className="mt-2 flex items-center gap-2 font-semibold">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onSay(e.target.checked)}
        data-testid={testId}
      />
      {children}
    </label>
  );
}

/** Listings nothing here is called: a person says once which rate plan each one means. */
function Unmatched({
  listings,
  ratePlans,
  propertyId,
  onMatch,
  saving,
}: {
  listings: readonly string[];
  ratePlans: ReadonlyArray<{ id: string; title: string }>;
  propertyId: string;
  onMatch: (fd: FormData) => void;
  saving: boolean;
}) {
  const t = useTranslations("pricing.import");
  return (
    <Alert tone="info" live={false} title={t("match.title")} data-testid="import-unmapped">
      <p>{t("match.body")}</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onMatch(new FormData(e.currentTarget));
        }}
        className="mt-3 flex flex-col items-start gap-3"
      >
        <input type="hidden" name="propertyId" value={propertyId} />
        {listings.map((l) => (
          <Select
            key={l}
            id={`listing-${l}`}
            name={`map.${l}`}
            label={l || t("match.everyLine")}
            defaultValue=""
            className="w-full sm:w-80"
          >
            <option value="">{t("match.skip")}</option>
            {ratePlans.map((rp) => (
              <option key={rp.id} value={rp.id}>
                {rp.title}
              </option>
            ))}
          </Select>
        ))}
        <Button
          type="submit"
          variant="secondary"
          size="sm"
          disabled={saving}
          data-testid="save-mapping"
        >
          {saving ? t("match.saving") : t("match.save")}
        </Button>
      </form>
    </Alert>
  );
}
