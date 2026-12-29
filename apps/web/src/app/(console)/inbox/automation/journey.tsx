"use client";

import { useTranslations, useLocale } from "next-intl";
import { Dotted } from "@/components/dotted";
import Link from "@/components/link";
import { Button, Card, cn, Switch } from "@/components/ui";
import { fieldWords, PHASES, whenWords } from "@/components/automatic/words";
import { channelLabel, listed } from "@/lib/format";
import { toWords } from "@/lib/text-fields";
import type { AutomaticPage, DraftInput, ListedMessage, OfferedMessage } from "@/server/automatic";

/** Where the answers to guests' own questions are set (spec 09 §9.2c). */
export const ANSWERS = "/inbox/automation/answers";
export const answersAlone = (p: AutomaticPage["answers"][number]): boolean => p.autoAnswer.on;

/** What a message is about, past its greeting: the first sentence worth reading. */
export function gist(text: string): string {
  const lines = text.split("\n").flatMap((l) => l.trim() || []);
  const greeted = lines.length > 1 && lines[0]!.length < 40;
  const signed = lines.length > 2 && lines.at(-1)!.startsWith("{{host.name");
  return lines.slice(greeted ? 1 : 0, signed ? -1 : undefined).join(" ");
}

/** The text somebody here reads best: in their own language where it is written, else the main one. */
export const readable = (d: Pick<DraftInput, "texts" | "mainLocale">, locale: string): string =>
  d.texts[locale] ?? d.texts[d.mainLocale] ?? Object.values(d.texts)[0] ?? "";

/** The messages along the stay, with what is still missing in it (spec 09 §9.5). */
export function Journey({
  page,
  highlighted,
  onSwitch,
  onAdd,
  busy,
}: {
  page: AutomaticPage;
  /** The message somebody has just written or added. */
  highlighted: readonly string[];
  onSwitch: (m: ListedMessage, on: boolean) => void;
  onAdd: (keys: string[]) => void;
  busy: boolean;
}) {
  const t = useTranslations("automatic");
  const answering = page.answers.filter(answersAlone).length;
  return (
    <Card data-testid="journey">
      <div className="relative -my-1">
        <span className="absolute inset-y-2 start-[5px] w-px bg-border" aria-hidden="true" />
        {PHASES.map((ph) => {
          const here = page.messages.filter((m) => ph.triggers.includes(m.trigger));
          const offer = page.offered.find((o) => o.usual && ph.triggers.includes(o.trigger));
          return (
            <section key={ph.key} className="mb-3 last:mb-0" aria-labelledby={`phase-${ph.key}`}>
              <h2
                id={`phase-${ph.key}`}
                className="relative flex items-center gap-3 py-1.5 font-sans text-sm font-semibold"
              >
                <span
                  className="h-[11px] w-[11px] shrink-0 rounded-full border-2 border-accent bg-surface"
                  aria-hidden="true"
                />
                {t(`phases.${ph.key}`)}
              </h2>
              <ul className="ms-6 divide-y divide-border">
                {here.map((m) => (
                  <Row
                    key={m.id}
                    m={m}
                    places={page.places.length}
                    fresh={highlighted.includes(m.id)}
                    onSwitch={page.may.manage ? (on) => onSwitch(m, on) : null}
                  />
                ))}
                {ph.key === "writes" ? (
                  <li className="flex items-center justify-between gap-4 py-3 text-sm">
                    <span className="min-w-0">
                      <span className="block text-xs text-muted">{t("answers.when")}</span>
                      <strong className="block font-semibold">{t("answers.title")}</strong>
                      <span className="block text-muted">
                        {t("answers.places", { n: answering })}
                      </span>
                    </span>
                    <Link
                      href={ANSWERS}
                      className="inline-flex shrink-0 items-center font-semibold text-accent hover:underline pointer-coarse:min-h-11"
                      data-testid="open-answers"
                    >
                      {t("answers.open")}
                    </Link>
                  </li>
                ) : null}
                {here.length === 0 && offer ? (
                  <Missing offer={offer} busy={busy} may={page.may.manage} onAdd={onAdd} />
                ) : null}
              </ul>
            </section>
          );
        })}
      </div>
    </Card>
  );
}

function Row({
  m,
  places,
  fresh,
  onSwitch,
}: {
  m: ListedMessage;
  /** How many there are, to say "all" for all of them. */
  places: number;
  fresh: boolean;
  onSwitch: ((on: boolean) => void) | null;
}) {
  const t = useTranslations("automatic");
  const locale = useLocale();
  const name = <bdi>{m.name}</bdi>;
  return (
    <li
      ref={fresh ? intoSight : undefined}
      className={cn(
        "flex items-start gap-4 py-3 text-sm",
        fresh && "-mx-3 rounded-control bg-selected px-3",
      )}
      data-testid="message-row"
      data-message={m.id}
      data-on={m.enabled ? "1" : "0"}
    >
      <div className="min-w-0 flex-1">
        <p className="text-xs text-muted">{whenWords(t, m)}</p>
        <Link
          href={`/inbox/automation/${m.id}`}
          className="inline-block max-w-full truncate font-semibold hover:underline"
        >
          {name}
        </Link>
        <p className="line-clamp-2 text-muted" dir="auto">
          {toWords(gist(readable(m, locale)), fieldWords(t))}
        </p>
        <p className="mt-1 text-xs text-muted">
          <Dotted parts={[...whoWords(t, m, places, locale), ...resultWords(t, m)]} />
        </p>
        {m.held > 0 || m.failed > 0 ? (
          <p className="mt-1 text-xs font-medium text-warning-soft-foreground">
            <Dotted
              parts={[
                m.held > 0 ? t("list.held", { n: m.held }) : null,
                m.failed > 0 ? t("list.failed", { n: m.failed }) : null,
              ]}
            />
          </p>
        ) : null}
      </div>
      {onSwitch ? (
        <Switch checked={m.enabled} onChange={onSwitch} testId="message-switch">
          <span className="sr-only">{m.name}</span>
        </Switch>
      ) : (
        <span className="shrink-0 text-xs text-muted">{t(m.enabled ? "list.on" : "list.off")}</span>
      )}
    </li>
  );
}

/** A message somebody has just written is not somewhere below the edge of the screen. */
const intoSight = (row: HTMLLIElement | null): void => row?.scrollIntoView({ block: "nearest" });

type Say = (key: string, values?: Record<string, string | number>) => string;

/** Who gets it, where that is not everybody. */
export function whoWords(
  t: Say,
  m: Pick<DraftInput, "conditions" | "texts">,
  places: number,
  locale: string,
): Array<string | null> {
  const c = m.conditions;
  const n = c.propertyIds?.length ?? 0;
  return [
    n > 0 && n < places ? t("list.places", { n }) : null,
    c.providers?.length
      ? listed(
          c.providers.map((p) => channelLabel(p, t("look.direct"))),
          locale,
        )
      : null,
    c.minNights && c.maxNights
      ? t("list.nightsBetween", { from: c.minNights, to: c.maxNights })
      : c.minNights
        ? t("list.nightsFrom", { n: c.minNights })
        : c.maxNights
          ? t("list.nightsTo", { n: c.maxNights })
          : null,
    c.freeBefore ? t("list.freeBefore") : null,
    c.freeAfter ? t("list.freeAfter") : null,
    t("list.languages", { n: Object.keys(m.texts).length }),
  ];
}

const resultWords = (t: Say, m: ListedMessage): Array<string | null> => [
  m.sent > 0 ? t("list.sent", { n: m.sent }) : null,
  m.late > 0 ? t("list.late", { n: m.late }) : null,
];

/** Nothing goes out in this part of the stay: the usual message for it, one press away. */
function Missing({
  offer,
  may,
  busy,
  onAdd,
}: {
  offer: OfferedMessage;
  may: boolean;
  busy: boolean;
  onAdd: (keys: string[]) => void;
}) {
  const t = useTranslations("automatic");
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3 text-sm text-muted">
      <span className="min-w-0 flex-1 basis-60">{t("list.nothing")}</span>
      {may ? (
        <Button
          size="sm"
          variant="secondary"
          disabled={busy}
          onClick={() => onAdd([offer.key])}
          data-testid={`add-${offer.key}`}
        >
          {t("list.addThis", { name: t(`ready.${offer.key}`) })}
        </Button>
      ) : null}
    </li>
  );
}
