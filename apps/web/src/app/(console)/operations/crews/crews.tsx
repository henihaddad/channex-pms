"use client";

import { useOptimistic, useState, type FormEvent } from "react";
import { useLocale, useTranslations } from "next-intl";
import {
  Button,
  Card,
  cn,
  Dialog,
  EmptyState,
  Field,
  Input,
  LinkButton,
  Select,
} from "@/components/ui";
import { listed } from "@/lib/format";
import type { CrewsPage, CrewView } from "@/server/crews";
import type { Person } from "@/server/today/week";
import { addCrewAction, changeCrewAction, crewMemberAction } from "./crews.actions";
import type { Change } from "@/components/use-change";

/** Who cleans, and where: crews are there for those who have several (OPS-5, OPS-9). */
export function Crews({
  page,
  change,
  busy,
  onAdd,
}: {
  page: CrewsPage;
  change: Change;
  busy: boolean;
  /** Opens the form for somebody new; null for whoever may add nobody. */
  onAdd: (() => void) | null;
}) {
  const t = useTranslations("crews");
  const locale = useLocale();
  const { crews, alone, can } = page;
  const nobody = alone.length === 0 && crews.every((c) => c.people.length === 0);
  const add = onAdd ? (
    <Button size={nobody ? "md" : "sm"} onClick={onAdd} data-testid="add-person">
      {t("who.add")}
    </Button>
  ) : can.invite ? (
    <LinkButton href="/settings/members" size="sm">
      {t("who.invite")}
    </LinkButton>
  ) : undefined;
  const join = (p: Person, c: CrewView) =>
    change(
      () => crewMemberAction({ crewId: c.id, userId: p.id, in: true }),
      t("said.in", { name: p.name, crew: c.name }),
      { back: () => crewMemberAction({ crewId: c.id, userId: p.id, in: false }) },
    );
  return (
    <Card
      title={t("who.title")}
      description={t("who.lead")}
      actions={nobody ? undefined : add}
      className="flex flex-col gap-4"
      data-testid="crews"
    >
      {nobody ? (
        <EmptyState
          title={t("who.nobody")}
          description={t(onAdd ? "who.nobodyAdd" : "who.nobodyHint")}
          action={add}
        />
      ) : (
        <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {crews.map((c) => (
            <Crew key={c.id} crew={c} page={page} change={change} busy={busy} onJoin={join} />
          ))}
          {alone.length > 0 ? (
            <li className="rounded-card border border-dashed border-border p-4" data-testid="alone">
              <h3 className="font-sans text-sm font-semibold">{t("alone.title")}</h3>
              <p className="mt-0.5 text-xs text-muted">
                {page.aloneIn === null
                  ? t("alone.everywhere")
                  : page.aloneIn.length > 0
                    ? t("alone.elsewhere", { towns: listed(page.aloneIn, locale) })
                    : t("alone.before")}
              </p>
              <ul className="mt-3 flex flex-col gap-2">
                {alone.map((p) => (
                  <li key={p.id} className="flex items-center justify-between gap-3 text-sm">
                    <bdi className="min-w-0 truncate">{p.name}</bdi>
                    {can.crews && crews.length > 0 ? (
                      <Select
                        size="sm"
                        value=""
                        onChange={(id) => {
                          const crew = crews.find((c) => c.id === id);
                          if (crew) join(p, crew);
                        }}
                        aria-label={t("alone.put", { name: p.name })}
                        className="w-36 shrink-0"
                        options={[
                          { value: "", label: t("alone.choose") },
                          ...crews.map((c) => ({ value: c.id, label: c.name })),
                        ]}
                      />
                    ) : null}
                  </li>
                ))}
              </ul>
            </li>
          ) : null}
        </ul>
      )}
      {can.crews ? <NewCrew change={change} busy={busy} /> : null}
    </Card>
  );
}

function Crew({
  crew,
  page,
  change,
  busy,
  onJoin,
}: {
  crew: CrewView;
  page: CrewsPage;
  change: Change;
  busy: boolean;
  onJoin: (p: Person, c: CrewView) => void;
}) {
  const t = useTranslations("crews");
  const [open, setOpen] = useState(false);
  const { can } = page;
  const others = page.candidates.filter((p) => !crew.people.some((m) => m.id === p.id));
  return (
    <li className="flex flex-col rounded-card border border-border p-4" data-crew={crew.name}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="min-w-0 font-sans text-sm font-semibold wrap-anywhere">
          <bdi>{crew.name}</bdi>
        </h3>
        {can.crews ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setOpen(true)}
            aria-label={t("crew.editLabel", { crew: crew.name })}
          >
            {t("crew.edit")}
          </Button>
        ) : null}
      </div>
      {crew.people.length === 0 ? (
        <p className="mt-2 text-xs font-medium text-warning">{t("crew.empty")}</p>
      ) : (
        <ul className="mt-2 flex flex-wrap gap-1.5" aria-label={t("crew.people")}>
          {crew.people.map((p) => (
            <li
              key={p.id}
              className={cn(
                "inline-flex max-w-full items-center rounded-full bg-default ps-3 text-sm",
                can.crews ? "" : "pe-3",
              )}
            >
              <bdi className="truncate py-1">{p.name}</bdi>
              {can.crews ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    change(
                      () => crewMemberAction({ crewId: crew.id, userId: p.id, in: false }),
                      t("said.out", { name: p.name, crew: crew.name }),
                      {
                        back: () => crewMemberAction({ crewId: crew.id, userId: p.id, in: true }),
                      },
                    )
                  }
                  aria-label={t("crew.out", { name: p.name, crew: crew.name })}
                  className="grid size-8 shrink-0 place-items-center rounded-full text-lg leading-none text-muted hover:text-foreground pointer-coarse:size-11"
                >
                  <span aria-hidden="true">×</span>
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {can.crews && others.length > 0 ? (
        <Select
          size="sm"
          value=""
          onChange={(id) => {
            const p = others.find((o) => o.id === id);
            if (p) onJoin(p, crew);
          }}
          aria-label={t("crew.addLabel", { crew: crew.name })}
          testId="crew-add"
          className="mt-3"
          options={[
            { value: "", label: t("crew.add") },
            ...others.map((p) => ({ value: p.id, label: p.name })),
          ]}
        />
      ) : null}
      {page.towns.length > 1 ? (
        <Towns crew={crew} towns={page.towns} may={can.crews} change={change} />
      ) : null}
      {open ? <EditCrew crew={crew} change={change} onClose={() => setOpen(false)} /> : null}
    </li>
  );
}

/** The towns a crew works in. Cleans elsewhere are never suggested to it; none chosen is everywhere. */
function Towns({
  crew,
  towns,
  may,
  change,
}: {
  crew: CrewView;
  towns: readonly string[];
  may: boolean;
  change: Change;
}) {
  const t = useTranslations("crews");
  const locale = useLocale();
  const [works, setWorks] = useOptimistic(crew.towns ?? []);
  if (!may)
    return (
      <p className="mt-3 text-xs text-muted">
        {crew.towns === null
          ? t("crew.worksEverywhere")
          : t("crew.worksIn", { towns: listed(crew.towns, locale) })}
      </p>
    );
  const save = (next: string[]) => {
    const was = crew.towns ?? [];
    change(
      () => changeCrewAction({ crewId: crew.id, towns: next }),
      next.length === 0
        ? t("said.everywhere", { crew: crew.name })
        : t("said.towns", { crew: crew.name, towns: listed(next, locale) }),
      {
        back: () => changeCrewAction({ crewId: crew.id, towns: was }),
        meanwhile: () => setWorks(next),
      },
    );
  };
  const pill = (on: boolean) =>
    cn(
      "inline-flex min-h-8 items-center rounded-full border px-3 text-sm pointer-coarse:min-h-11",
      on
        ? "border-accent bg-accent-soft font-medium text-accent-soft-foreground"
        : "border-border hover:bg-default",
    );
  return (
    <div role="group" aria-label={t("crew.whereLabel", { crew: crew.name })} className="mt-4">
      <p className="text-xs font-semibold text-muted">{t("crew.where")}</p>
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        <button
          type="button"
          aria-pressed={works.length === 0}
          onClick={() => save([])}
          className={pill(works.length === 0)}
        >
          {t("crew.everywhere")}
        </button>
        {towns.map((town) => (
          <button
            key={town}
            type="button"
            aria-pressed={works.includes(town)}
            onClick={() =>
              save(
                works.includes(town)
                  ? works.filter((x) => x !== town)
                  : towns.filter((x) => x === town || works.includes(x)),
              )
            }
            className={pill(works.includes(town))}
          >
            <bdi>{town}</bdi>
          </button>
        ))}
      </div>
    </div>
  );
}

function EditCrew({
  crew,
  change,
  onClose,
}: {
  crew: CrewView;
  change: Change;
  onClose: () => void;
}) {
  const t = useTranslations("crews");
  const tp = useTranslations("perPlace");
  const rename = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const name = String(new FormData(e.currentTarget).get("crewName") ?? "").trim();
    if (name === "") return e.currentTarget.querySelector("input")?.focus();
    onClose();
    if (name !== crew.name)
      change(() => changeCrewAction({ crewId: crew.id, name }), t("said.renamed", { crew: name }), {
        back: () => changeCrewAction({ crewId: crew.id, name: crew.name }),
      });
  };
  return (
    <Dialog open onClose={onClose} title={crew.name} testId="crew-edit">
      <form onSubmit={rename} className="flex flex-col gap-4">
        <Field label={t("new.name")} name="crewName" defaultValue={crew.name} maxLength={80} />
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {tp("cancel")}
          </Button>
          <Button type="submit">{tp("save")}</Button>
        </div>
      </form>
      <div className="mt-5 border-t border-border pt-4">
        <p className="text-sm text-muted">{t("away.body")}</p>
        <Button
          variant="danger"
          size="sm"
          className="mt-3"
          onClick={() => {
            onClose();
            change(
              () => changeCrewAction({ crewId: crew.id, away: true }),
              t("said.away", { crew: crew.name }),
              { back: () => changeCrewAction({ crewId: crew.id, away: false }) },
            );
          }}
          data-testid="crew-away"
        >
          {t("away.confirm")}
        </Button>
      </div>
    </Dialog>
  );
}

function NewCrew({ change, busy }: { change: Change; busy: boolean }) {
  const t = useTranslations("crews");
  const [open, setOpen] = useState(false);
  const add = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const name = String(new FormData(e.currentTarget).get("crewName") ?? "").trim();
    if (name === "") return e.currentTarget.querySelector("input")?.focus();
    setOpen(false);
    change(() => addCrewAction(name), t("said.created", { crew: name }));
  };
  return open ? (
    <form onSubmit={add} className="flex flex-wrap items-center gap-2">
      <Input
        name="crewName"
        aria-label={t("new.name")}
        placeholder={t("new.example")}
        maxLength={80}
        autoFocus
        className="w-full sm:w-64"
      />
      <Button type="submit" disabled={busy}>
        {t("new.add")}
      </Button>
      <Button variant="ghost" onClick={() => setOpen(false)}>
        {t("new.cancel")}
      </Button>
    </form>
  ) : (
    <Button
      variant="secondary"
      size="sm"
      className="self-start"
      onClick={() => setOpen(true)}
      data-testid="new-crew"
    >
      {t("new.open")}
    </Button>
  );
}
