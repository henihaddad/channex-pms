"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { LinkWork } from "@pms/core";
import { Dotted } from "@/components/dotted";
import { Button, Card, cn } from "@/components/ui";
import type { useChange } from "@/components/use-change";
import { commas, elapsed, languageName, listed } from "@/lib/format";
import type { LinkPerson, LinksView, LinkToSend } from "@/server/links";
import type { CrewsPage } from "@/server/crews";
import { Details, MakeNewLink, SendLink, TakeOff, useAct } from "./people-dialogs";
import { cleansRegularly } from "./regular";
import { theirLinkAction } from "./people.actions";

/** What is open over the page: somebody new, somebody's details, a question, or a link to send. */
export type Asked =
  | { at: "add" }
  | { at: "change" | "renew" | "remove"; who: LinkPerson }
  | { at: "send"; link: LinkToSend; why: WhySent; theirs?: number };
/** Why somebody gets their link: they are new, need it again, a clean waits for their yes, or for a day of theirs. */
export type WhySent = "fresh" | "again" | "clean" | "day";
export type Ask = (next: Asked | null) => void;
export type Show = ReturnType<typeof useChange>["show"];

export const workOf = (p: Pick<LinkPerson, "roleKey">): LinkWork =>
  p.roleKey === "cleaner" ? "cleans" : "repairs";

/**
 * Who works with a link of their own (spec 08 §8.7a): whether they opened it, what waits for their
 * yes, and the link to send once more.
 */
export function PeopleWithALink({
  links,
  page,
  asked,
  ask,
  show,
}: {
  links: LinksView;
  page: CrewsPage;
  asked: Asked | null;
  ask: Ask;
  show: Show;
}) {
  const t = useTranslations("byLink");
  return (
    <>
      {links.people.length > 0 ? (
        <Card
          id="links"
          title={t("title")}
          description={t("lead")}
          className="scroll-mt-24"
          data-testid="links"
        >
          <ul className="divide-y divide-border">
            {links.people.map((p) => (
              <Person key={p.id} person={p} habits={page.habits} ask={ask} show={show} />
            ))}
          </ul>
        </Card>
      ) : null}
      {asked?.at === "add" ? (
        <Details links={links} page={page} who={null} ask={ask} show={show} />
      ) : null}
      {asked?.at === "change" ? (
        <Details links={links} page={page} who={asked.who} ask={ask} show={show} />
      ) : null}
      {asked?.at === "renew" ? <MakeNewLink who={asked.who} ask={ask} /> : null}
      {asked?.at === "remove" ? <TakeOff who={asked.who} ask={ask} show={show} /> : null}
      {asked?.at === "send" ? (
        <SendLink
          link={asked.link}
          why={asked.why}
          theirs={asked.theirs}
          onClose={() => ask(null)}
          show={show}
        />
      ) : null}
    </>
  );
}

/** So many places are named; the others are a number. */
const NAMED = 3;

function Person({
  person: p,
  habits,
  ask,
  show,
}: {
  person: LinkPerson;
  habits: CrewsPage["habits"];
  ask: Ask;
  show: Show;
}) {
  const t = useTranslations("byLink");
  const locale = useLocale();
  // one look at the clock for as long as the page stands
  const [now] = useState(() => new Date());
  const { act, busy } = useAct((error) => show({ text: error, error: true }));
  const work = workOf(p);
  const { all, places } = cleansRegularly(habits, p.id);
  const named = places.slice(0, NAMED).map((x) => x.title);
  const where = all
    ? t("regular.all")
    : places.length > NAMED
      ? t("regular.more", { places: commas(named, locale), n: places.length - NAMED })
      : t("regular.some", { places: listed(named, locale) });
  return (
    <li
      data-person={p.name}
      data-opened={p.seenAt !== null}
      className="flex flex-wrap items-center gap-x-4 gap-y-2.5 py-3.5 first:pt-0 last:pb-0"
    >
      <div className="min-w-0 flex-1 basis-64">
        <p className="truncate font-semibold text-foreground">
          <bdi>{p.name}</bdi>
        </p>
        <p className="text-sm text-muted">
          <Dotted
            parts={[
              t(`work.${work}`),
              languageName(p.language, locale),
              p.phone ? <span dir="ltr">{p.phone}</span> : null,
              p.email ? <span dir="ltr">{p.email}</span> : null,
            ]}
          />
        </p>
        {places.length > 0 ? (
          <p className="text-sm text-muted" data-testid="cleans-at">
            {where}
          </p>
        ) : null}
        <p className="text-sm text-muted" suppressHydrationWarning>
          <span className={cn(p.seenAt === null && "font-medium text-warning-soft-foreground")}>
            {p.seenAt === null ? t("notSeen") : t("seen", { ago: elapsed(p.seenAt, now, locale) })}
          </span>
          {" · "}
          {t(`ahead.${work}`, { count: p.ahead })}
          {p.unanswered > 0 ? (
            <>
              {" · "}
              <span className="font-medium text-foreground">
                {t("unanswered", { count: p.unanswered })}
              </span>
            </>
          ) : null}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          variant={p.seenAt === null ? "primary" : "secondary"}
          size="sm"
          disabled={busy}
          aria-busy={busy || undefined}
          aria-label={t("sendLabel", { name: p.name })}
          onClick={() =>
            act(
              () => theirLinkAction({ userId: p.id }),
              ({ link }) => ask({ at: "send", link, why: "again" }),
            )
          }
          data-testid="link-open"
        >
          {t("send")}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          aria-label={t("changeLabel", { name: p.name })}
          onClick={() => ask({ at: "change", who: p })}
          data-testid="person-change"
        >
          {t("change")}
        </Button>
      </div>
    </li>
  );
}
