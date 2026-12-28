import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { CLEANER_LANGUAGES, cleanerLanguage } from "@pms/core";
import type { CleanedHome } from "@pms/db";
import { LANGUAGE_NAMES } from "@/components/clean-words";
import { Dots } from "@/components/dots";
import Link from "@/components/link";
import {
  Alert,
  Card,
  Chip,
  ConfirmSubmit,
  EmptyState,
  LinkButton,
  PageHeader,
  Select,
  SubmitButton,
  TextareaField,
} from "@/components/ui";
import { capital, day, elapsed } from "@/lib/format";
import type { CleanersDesk, Person } from "@/server/cleaning";
import { guard } from "@/server/guard";
import { currentSession } from "@/server/session";
import { CleanerForm } from "./cleaner-form";
import {
  loadCleaners,
  mailLinkAction,
  newLinkAction,
  removeCleanerAction,
  saveHomeAction,
} from "./cleaners.actions";
import { LinkCode, ShareLink } from "./share";

export async function generateMetadata() {
  const t = await getTranslations("cleaners");
  return { title: t("title") };
}

type Search = Record<string, string | undefined>;
type Entry = CleanersDesk["cleaners"][number];

/**
 * Who cleans which home (spec 08 §8.7a; personas: the operations coordinator and the
 * owner-operator): the people with a link of their own, then every home with who does it as a
 * rule and how they get in.
 */
export default async function CleanersPage({ searchParams }: { searchParams: Promise<Search> }) {
  const [sp, desk, t, session] = await Promise.all([
    searchParams,
    guard(() => loadCleaners()),
    getTranslations("cleaners"),
    currentSession(),
  ]);
  const editing = desk.cleaners.find((c) => c.id === sp.edit) ?? null;
  const open = sp.edit === "new" || editing !== null;
  return (
    <div className="flex flex-col gap-5" data-testid="cleaners-page">
      <PageHeader
        title={t("title")}
        description={t("lead")}
        actions={
          open || desk.cleaners.length === 0 ? null : (
            <LinkButton
              href="/operations/cleaners?edit=new"
              variant="primary"
              data-testid="add-cleaner"
            >
              {t("add")}
            </LinkButton>
          )
        }
      />
      <News search={sp} desk={desk} />
      {open ? <Edit desk={desk} cleaner={editing} /> : null}
      {desk.cleaners.length === 0 && !open ? (
        <Card>
          <EmptyState
            title={t("none.title")}
            description={<span className="block max-w-[640px]">{t("none.body")}</span>}
            action={
              <LinkButton
                href="/operations/cleaners?edit=new"
                variant="primary"
                data-testid="add-cleaner"
              >
                {t("add")}
              </LinkButton>
            }
          />
        </Card>
      ) : null}
      {open ? null : (
        <>
          {desk.cleaners.length > 0 ? (
            <ul className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-2">
              {desk.cleaners.map((c) => (
                <Cleaner key={c.id} cleaner={c} />
              ))}
            </ul>
          ) : null}
          {desk.homes.length > 0 ? (
            <Card id="homes" title={t("homes.title")} description={t("homes.line")}>
              <ul className="divide-y divide-border">
                {desk.homes.map((h) => (
                  <Home
                    key={h.propertyId}
                    home={h}
                    people={desk.people}
                    me={session?.userId ?? null}
                    open={sp.open === h.propertyId}
                  />
                ))}
              </ul>
            </Card>
          ) : null}
        </>
      )}
    </div>
  );
}

/** What the last press did, in words. */
async function News({ search, desk }: { search: Search; desk: CleanersDesk }) {
  const t = await getTranslations("cleaners.news");
  const n = Number(search.n ?? 0) || 0;
  const home = desk.homes.find((h) => h.propertyId === search.home);
  const who = desk.cleaners.find((c) => c.id === search.who)?.name ?? "";
  const done = ["added", "saved", "mailed", "renewed", "removed"].find((x) => x === search.done);
  if (!home && !done) return null;
  const name = home ? (home.assigneeName ?? "") : who;
  const line = home
    ? t(home.assigneeId ? "home" : "homeNobody", { home: home.title, name })
    : t(done!, { name });
  const more = [
    n > 0 ? t(done === "removed" ? "freed" : "given", { n, name }) : null,
    search.mailed ? t("byMail") : done === "added" ? t("addedNext", { name }) : null,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <Alert tone="success" title={line} data-testid="cleaners-news">
      {more}
    </Alert>
  );
}

async function Edit({ desk, cleaner }: { desk: CleanersDesk; cleaner: Entry | null }) {
  const [t, locale, messages] = await Promise.all([
    getTranslations("cleaners"),
    getLocale(),
    getMessages(),
  ]);
  return (
    <>
      <Card title={cleaner ? t("form.change", { name: cleaner.name }) : t("add")}>
        <NextIntlClientProvider locale={locale} messages={{ cleaners: messages.cleaners }}>
          <CleanerForm
            key={cleaner?.id ?? "new"}
            cleaner={{
              id: cleaner?.id ?? null,
              name: cleaner?.name ?? "",
              phone: cleaner?.phone ? `+${cleaner.phone}` : "",
              email: cleaner?.email ?? "",
              language: cleaner ? cleanerLanguage(cleaner.language) : desk.language,
            }}
            homes={desk.homes.map((h) => ({
              id: h.propertyId,
              title: h.title,
              mine: cleaner !== null && h.assigneeId === cleaner.id,
              whose: h.assigneeId && h.assigneeId !== cleaner?.id ? h.assigneeName : null,
            }))}
            languages={CLEANER_LANGUAGES.map((l) => ({ value: l, label: LANGUAGE_NAMES[l] }))}
          />
        </NextIntlClientProvider>
      </Card>
      {cleaner ? (
        <Card title={t("link.title")} description={t("link.line", { name: cleaner.name })}>
          <div className="flex flex-wrap gap-2">
            <form action={newLinkAction}>
              <input type="hidden" name="cleanerId" value={cleaner.id} />
              <ConfirmSubmit
                variant="secondary"
                title={t("link.renewTitle")}
                body={t("link.renewBody", { name: cleaner.name })}
                confirmLabel={t("link.renew")}
                cancelLabel={t("form.cancel")}
                testId="renew-link"
              >
                {t("link.renew")}
              </ConfirmSubmit>
            </form>
            <form action={removeCleanerAction}>
              <input type="hidden" name="cleanerId" value={cleaner.id} />
              <ConfirmSubmit
                title={t("link.removeTitle", { name: cleaner.name })}
                body={t("link.removeBody", { n: cleaner.ahead, name: cleaner.name })}
                confirmLabel={t("link.remove")}
                cancelLabel={t("form.cancel")}
                testId="remove-cleaner"
              >
                {t("link.remove")}
              </ConfirmSubmit>
            </form>
          </div>
        </Card>
      ) : null}
    </>
  );
}

async function Cleaner({ cleaner: c }: { cleaner: Entry }) {
  const [t, locale] = await Promise.all([getTranslations("cleaners"), getLocale()]);
  const month = (iso: string) =>
    new Intl.DateTimeFormat(locale, { month: "long", timeZone: "UTC" }).format(
      new Date(`${iso}-15T00:00:00Z`),
    );
  const finished = c.finished.filter((x) => x.n > 0);
  return (
    <li
      className="flex flex-col gap-4 rounded-card border border-border bg-surface p-5"
      data-testid="cleaner"
      data-cleaner={c.id}
      data-opened={c.seenAt !== null}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="truncate font-display text-lg font-bold">
            <bdi>{c.name}</bdi>
          </h2>
          <p className="text-sm text-muted">
            <Dots
              parts={[
                LANGUAGE_NAMES[cleanerLanguage(c.language)],
                c.phone && `\u2066+${c.phone}\u2069`,
                c.email,
              ]}
            />
          </p>
        </div>
        <Chip size="sm" color={c.seenAt ? "success" : "warning"} className="shrink-0">
          {c.seenAt ? t("opened", { ago: elapsed(c.seenAt, new Date(), locale) }) : t("notOpened")}
        </Chip>
      </div>
      <div className="flex flex-col gap-1 text-sm">
        <p>
          {c.homes.length > 0 ? (
            <Dots parts={c.homes} />
          ) : (
            <span className="text-muted">{t("noHomes")}</span>
          )}
        </p>
        <p className="text-muted">
          {t("ahead", { n: c.ahead })}
          {c.next ? (
            <>
              {" · "}
              {t("next", { date: day(c.next.date, locale), home: c.next.title })}
            </>
          ) : null}
        </p>
        {finished.length > 0 ? (
          <p className="text-muted">
            <Dots
              parts={finished.map((x) =>
                capital(t("finished", { month: month(x.month), n: x.n }), locale),
              )}
            />
          </p>
        ) : null}
      </div>
      <div className="mt-auto flex flex-wrap items-center gap-2">
        <ShareLink share={c.share} strong={!c.seenAt} />
        <LinkCode id={c.id} name={c.name} url={c.share.url} />
        {c.email ? (
          <form action={mailLinkAction}>
            <input type="hidden" name="cleanerId" value={c.id} />
            <SubmitButton
              size="sm"
              variant="secondary"
              pendingLabel={t("send.mailing")}
              testId="mail-link"
            >
              {t("send.mail")}
            </SubmitButton>
          </form>
        ) : null}
        <Link
          href={`/operations/cleaners?edit=${c.id}`}
          className="ms-auto inline-flex min-h-8 items-center text-sm font-semibold text-accent hover:underline pointer-coarse:min-h-11"
          aria-label={t("form.change", { name: c.name })}
          data-testid="change-cleaner"
        >
          {t("change")}
        </Link>
      </div>
    </li>
  );
}

/** One home: whose it is, and how they get in. Closed until somebody wants to change it. */
async function Home({
  home: h,
  people,
  me,
  open,
}: {
  home: CleanedHome;
  people: Person[];
  me: string | null;
  open: boolean;
}) {
  const t = await getTranslations("cleaners.homes");
  return (
    <li data-testid="home" data-home={h.propertyId}>
      <details className="group" open={open || undefined}>
        <summary className="grid cursor-pointer list-none grid-cols-[minmax(0,1fr)_auto] items-center gap-x-5 gap-y-1 py-3 md:grid-cols-[minmax(0,1.1fr)_minmax(0,0.8fr)_minmax(0,1.4fr)_5rem] [&::-webkit-details-marker]:hidden">
          <span className="truncate font-semibold">
            <bdi>{h.title}</bdi>
          </span>
          <span className="col-start-1 truncate text-sm md:col-start-auto" data-testid="whose">
            {h.assigneeName ? (
              <bdi>{h.assigneeName}</bdi>
            ) : (
              <span className="text-warning-soft-foreground">{t("nobody")}</span>
            )}
          </span>
          <span className="col-span-2 flex flex-wrap gap-x-3 text-sm text-muted md:col-span-1">
            {h.nobody > 0 ? (
              <span className="font-medium text-warning-soft-foreground">
                {t("open", { n: h.nobody })}
              </span>
            ) : null}
            <span>{t(h.access ? "accessWritten" : "accessMissing")}</span>
          </span>
          <span className="col-start-2 row-start-1 text-end text-sm font-semibold text-accent group-open:invisible md:col-start-4">
            {t("change")}
          </span>
        </summary>
        <form
          // what was saved is what the fields start with again
          key={`${h.assigneeId ?? ""}:${h.access ?? ""}`}
          action={saveHomeAction}
          className="grid gap-4 pt-1 pb-5 lg:grid-cols-2"
        >
          <input type="hidden" name="propertyId" value={h.propertyId} />
          <Select
            id={`who-${h.propertyId}`}
            name="assigneeId"
            label={t("person")}
            description={t("personHint")}
            defaultValue={h.assigneeId ?? ""}
            testId="home-cleaner"
          >
            <option value="">{t("personNone")}</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.id === me ? t("you", { name: p.name }) : p.name}
              </option>
            ))}
          </Select>
          <TextareaField
            id={`access-${h.propertyId}`}
            name="access"
            label={t("access")}
            description={t("accessHint")}
            defaultValue={h.access ?? ""}
            required={false}
            rows={3}
            maxLength={2000}
            className="[&_textarea]:[unicode-bidi:plaintext]"
          />
          <div className="lg:col-span-2">
            <SubmitButton size="sm" pendingLabel={t("saving")} testId="save-home">
              {t("save")}
            </SubmitButton>
          </div>
        </form>
      </details>
    </li>
  );
}
