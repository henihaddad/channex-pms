"use client";

import { useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { startingPrice, type RailBreach, type UnreadLine } from "@pms/core";
import { Dotted } from "@/components/dotted";
import { undoPrices } from "@/components/smart-pricing/undo";
import {
  Alert,
  Button,
  Card,
  Checkbox,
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
import { minorToDecimal } from "@/lib/amounts";
import { day, dayMonthYear, exactMoney, listed, share } from "@/lib/format";
import type { RateFileAnswer, Some } from "@/server/rate-file";
import { importRatesAction, matchListingsAction } from "./pricing.actions";

/** What somebody decided about what they were shown: their limits, and prices set by hand. */
interface Said {
  override: boolean;
  replaceHeld: boolean;
}
const NOTHING_SAID: Said = { override: false, replaceHeld: false };

/** Half of what a request may carry (`next.config.ts`): Arabic and accents are sent as longer codes. */
const MOST_BYTES = 2_000_000;

/** What the form is showing: the lines somebody gave it, and what came of them. */
type Stage =
  | { at: "file"; tooLarge?: true }
  | { at: "seen"; answer: RateFileAnswer }
  | { at: "written"; answer: RateFileAnswer; undo: "open" | "done" | "refused" };

/**
 * Prices from a file (spec 06 §6.7): read, show what would change, and only then write it (BULK-1).
 * Whatever is altered after that starts again: nothing is written that was not shown first.
 */
export function ImportForm({
  propertyId,
  currency,
  today,
  ratePlans,
}: {
  propertyId: string;
  currency: string;
  /** The day it is at the listing, for the example. */
  today: string;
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

  const send = (text: string, how: Said, apply: boolean) => {
    const fd = new FormData();
    fd.set("propertyId", propertyId);
    fd.set("csv", text);
    if (how.override) fd.set("override", "on");
    if (how.replaceHeld) fd.set("replaceHeld", "on");
    if (apply) fd.set("apply", "1");
    return importRatesAction(fd);
  };
  const change = (text: string) => {
    setCsv(text);
    setSaid(NOTHING_SAID);
    setStage({ at: "file" });
  };
  const look = (how: Said = said, text = csv) => {
    setSaid(how);
    setDoing("look");
    start(async () => setStage({ at: "seen", answer: await send(text, how, false) }));
  };
  const choose = async (file: File) => {
    if (file.size > MOST_BYTES) {
      change("");
      return setStage({ at: "file", tooLarge: true });
    }
    const text = await file.text();
    change(text);
    // a file is complete, lines being typed are not
    look(NOTHING_SAID, text);
  };
  const write = () => {
    setDoing("write");
    start(async () => {
      const answer = await send(csv, said, true);
      setStage(answer.undoId ? { at: "written", answer, undo: "open" } : { at: "seen", answer });
    });
  };
  const match = (fd: FormData) => {
    setDoing("match");
    start(async () => {
      await matchListingsAction(fd);
      setStage({ at: "seen", answer: await send(csv, said, false) });
    });
  };
  const undo = (id: string, answer: RateFileAnswer) => {
    setDoing("undo");
    start(async () => {
      const back = await undoPrices([{ id, propertyId }]);
      setStage({ at: "written", answer, undo: back ? "done" : "refused" });
      router.refresh();
    });
  };

  return (
    <Card title={t("title")} description={t("intro", { currency })}>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <label
            className={buttonClasses(
              "secondary",
              "md",
              "cursor-pointer has-focus-visible:outline-2 has-focus-visible:outline-accent",
            )}
          >
            {t("choose")}
            <input
              type="file"
              accept=".csv,.txt,text/csv,text/plain"
              className="sr-only"
              onChange={(e) => {
                const file = e.target.files?.[0];
                // the same file again, once it is corrected, is a new choice
                e.target.value = "";
                if (file) void choose(file);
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
          placeholder={`date,price\n${today},${minorToDecimal(startingPrice(currency), currency)}`}
          dir="ltr"
          className="font-mono text-xs"
          data-testid="import-csv"
          aria-label={t("lines")}
          spellCheck={false}
        />
        {stage.at === "file" && stage.tooLarge ? <Alert tone="error">{t("tooLarge")}</Alert> : null}
        {stage.at === "file" ? (
          <div>
            <Button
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
              <Button onClick={write} disabled={pending} data-testid="apply-import">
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

/** A file that can't be read at all, or the lines of one that can. */
function Unreadable({ answer, currency }: { answer: RateFileAnswer; currency: string }) {
  const t = useTranslations("pricing.import");
  const locale = useLocale();
  if (answer.problems.length > 0)
    return (
      <Alert tone="error" data-testid="parse-errors">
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
          one: l.couldBe ? dayMonthYear(l.couldBe[0], locale) : "",
          other: l.couldBe ? dayMonthYear(l.couldBe[1], locale) : "",
        });
  const columns = answer.columns.map((name) => t("quoted", { name }));
  return (
    <>
      <p className="text-xs text-muted">
        {t("columns", { list: listed(columns, locale) })}{" "}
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
function FirstOf({ list, children }: { list: Some<unknown>; children: ReactNode }) {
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
  const waiting = answer.refused.count + answer.held > 0;
  const read = count + answer.outside > 0 || waiting;
  if (answer.problems.length > 0 || (!read && answer.unmatched.length > 0)) return null;
  const terms = (v: { rate?: number; minStay?: number }, other: { minStay?: number }) => (
    <Dotted
      parts={[
        v.rate === undefined ? "—" : exactMoney(v.rate, currency, locale),
        v.minStay === other.minStay ? null : t("minStay", { n: v.minStay ?? 1 }),
      ]}
    />
  );
  return (
    <div data-testid="import-changes">
      <p className="font-semibold" role="status" data-testid="import-cells">
        {count > 0 ? t("changes", { n: count }) : t(waiting ? "nothingYet" : "nothing")}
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
  const why = (r: RailBreach): string => {
    if (r.kind === "negative") return t("why.negative");
    if (r.kind === "move")
      return t("why.move", { move: share(r.moveBps, locale), limit: share(r.limitBps, locale) });
    return t(`why.${r.kind}`, { limit: exactMoney(r.limitMinor, currency, locale) });
  };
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
              <Dotted
                parts={[
                  day(row.date, locale),
                  exactMoney(row.priceMinor, currency, locale),
                  why(reason),
                ]}
              />
            </li>
          ))}
        </FirstOf>
      )}
      <Checkbox
        className="mt-2 font-semibold"
        checked={override}
        disabled={disabled}
        onChange={onOverride}
        testId="import-override"
      >
        {t("override")}
      </Checkbox>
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
      <Checkbox
        className="mt-2 font-semibold"
        checked={replace}
        disabled={disabled}
        onChange={onReplace}
        testId="import-replace"
      >
        {t("replace")}
      </Checkbox>
    </Alert>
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
