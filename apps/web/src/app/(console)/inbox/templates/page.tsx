import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { AUTOPILOT_LANGUAGES, fillIn } from "@pms/core";
import { languageName } from "@/components/autopilot-text";
import { May } from "@/components/doors";
import Link from "@/components/link";
import { variableWords, type SayWords } from "@/components/message-words";
import {
  Alert,
  Card,
  Chip,
  cn,
  ConfirmSubmit,
  EmptyState,
  LinkButton,
  PageHeader,
} from "@/components/ui";
import { guard } from "@/server/guard";
import { PROVIDER_LABELS } from "@/server/inbox";
import { archiveTemplateAction } from "../inbox.actions";
import { loadTemplateDesk, previewTemplateAction } from "../messages.actions";
import { TemplateEditor, type Draft } from "./template-editor";

export async function generateMetadata() {
  const t = await getTranslations("inbox");
  return { title: t("templates") };
}

/** Languages guests write in most; a text in another one keeps its own code in the list. */
const LANGUAGES = [...AUTOPILOT_LANGUAGES, "de", "it", "nl", "pl", "sv", "da", "no", "ru", "uk"];

const href = (q: Record<string, string>) => `/inbox/templates?${new URLSearchParams(q).toString()}`;

/** A text in one line, with the names of its values in place of how they are spelled. */
const inShort = (body: string, t: SayWords): string =>
  fillIn(body.replace(/\[\[|\]\]/g, ""), {} as Parameters<typeof fillIn>[1])
    .pieces.map((p) => (p.variable ? `[${variableWords(p.variable, t)}]` : p.text))
    .join("");

/**
 * The host's own texts (spec 09 §9.3), for guest relations: one line for a message, however many
 * languages it is written in, with what sends it, and beside it the text with a preview.
 */
export default async function TemplatesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const sp = await searchParams;
  const locale = await getLocale();
  const t = await getTranslations("inbox");
  const te = await getTranslations("templateEditor");
  const words = (await getTranslations("messageWords")) as unknown as SayWords;
  const { groups, listings } = await guard(() => loadTemplateDesk());
  const all = groups.flatMap((g) => g.variants);
  const readable = (g: (typeof groups)[number]) =>
    g.variants.find((v) => v.locale === locale) ??
    g.variants.find((v) => v.locale === "en") ??
    g.variants[0]!;
  const chosen =
    sp.edit === "new"
      ? null
      : (all.find((v) => v.id === sp.edit) ?? (groups[0] ? readable(groups[0]) : null));
  // another language of a message starts from the words there are
  const from = sp.edit === "new" ? all.find((v) => v.id === sp.from) : undefined;
  const taken = new Set(groups.find((g) => g.name === from?.name)?.variants.map((v) => v.locale));
  const source = chosen ?? from;
  const draft: Draft = {
    id: chosen?.id ?? null,
    name: source?.name ?? "",
    category: source?.category ?? "general",
    locale:
      chosen?.locale ??
      LANGUAGES.find((l) => l === sp.language) ??
      (from ? LANGUAGES.find((l) => !taken.has(l)) : undefined) ??
      "en",
    body: source?.body ?? "",
    channelScope: source?.channelScope ?? null,
  };
  const first = await guard(() =>
    previewTemplateAction({ body: draft.body, language: draft.locale, listing: null }),
  );
  const messages = await getMessages();
  const group = chosen && groups.find((g) => g.name === chosen.name);
  // a phone shows one thing at a time: the list, or the text that was picked from it
  const picked = sp.edit !== undefined || groups.length === 0;

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("templates")}
        description={te("lead")}
        actions={
          <>
            <LinkButton href="/inbox/automation/ready">{t("auto.ready")}</LinkButton>
            <May do="template:manage">
              <LinkButton
                href="/inbox/templates?edit=new"
                variant="primary"
                data-testid="new-template"
              >
                {te("new")}
              </LinkButton>
            </May>
          </>
        }
      />
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        {groups.length === 0 ? (
          <EmptyState title={t("noTemplatesTitle")} description={t("noTemplates")} />
        ) : (
          <ul
            className={cn("flex flex-col gap-2", picked && "max-lg:hidden")}
            aria-label={t("templates")}
          >
            {groups.map((g) => {
              const open = g === group;
              const lead = readable(g);
              const warned = g.variants.find((v) => v.warnings.length > 0);
              return (
                <li
                  key={g.name}
                  data-testid="template-row"
                  aria-current={open || undefined}
                  className={cn(
                    "flex flex-col gap-2 rounded-card border bg-surface p-4",
                    open ? "border-accent ring-1 ring-accent" : "border-border",
                  )}
                >
                  <Link
                    href={href({ edit: lead.id })}
                    className="min-w-0 rounded-control text-sm font-semibold hover:underline"
                  >
                    <span dir="auto" className="block truncate">
                      {g.name}
                    </span>
                  </Link>
                  <p dir="auto" className="line-clamp-2 text-[13px] text-muted">
                    {inShort(lead.body, words)}
                  </p>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {g.variants.map((v) => (
                      <Link
                        key={v.id}
                        href={href({ edit: v.id })}
                        aria-current={v.id === chosen?.id ? "true" : undefined}
                        aria-label={te("openIn", {
                          name: g.name,
                          language: languageName(v.locale, locale),
                        })}
                        className={cn(
                          "inline-flex h-6 items-center rounded-full border px-2.5 text-[11px] font-semibold uppercase pointer-coarse:h-8 pointer-coarse:px-3.5",
                          v.id === chosen?.id
                            ? "border-accent bg-selected"
                            : "border-border hover:bg-default",
                        )}
                      >
                        {v.locale}
                      </Link>
                    ))}
                    {warned ? (
                      <Chip color="warning" size="sm" data-testid="promo-warning">
                        {te("advert")}
                      </Chip>
                    ) : null}
                    <span className="ms-auto text-xs text-muted">
                      {g.rules.some((r) => r.enabled)
                        ? te("sentBy", { n: g.rules.filter((r) => r.enabled).length })
                        : te("byHand")}
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        <Card
          title={
            chosen ? (
              <May do="template:manage" otherwise={<bdi>{chosen.name}</bdi>}>
                {te("edit")}
              </May>
            ) : from ? (
              te("newLanguage", { name: from.name })
            ) : (
              te("newTitle")
            )
          }
          actions={
            groups.length > 0 ? (
              <Link
                href="/inbox/templates"
                className="text-sm font-semibold text-accent hover:underline lg:hidden"
              >
                {te("back")}
              </Link>
            ) : null
          }
          className={picked ? undefined : "max-lg:hidden"}
          data-testid="template-editor"
        >
          <div className="flex flex-col gap-5">
            {sp.saved && chosen ? (
              <Alert tone="success" data-testid="template-saved">
                {te("saved")}
              </Alert>
            ) : null}
            {group?.rules.length ? (
              <p className="text-[13px] text-muted">
                {te("rules")}{" "}
                {group.rules.map((r, i) => (
                  <span key={r.id}>
                    {i > 0 ? ", " : ""}
                    <Link
                      href={`/inbox/automation?rule=${r.id}`}
                      className="font-semibold text-accent hover:underline"
                    >
                      <bdi>{r.name}</bdi>
                    </Link>
                    {r.enabled ? "" : ` (${te("off")})`}
                  </span>
                ))}
              </p>
            ) : null}
            <NextIntlClientProvider
              locale={locale}
              messages={{
                templateEditor: messages.templateEditor!,
                messageWords: messages.messageWords!,
              }}
            >
              <TemplateEditor
                key={`${draft.id ?? "new"}-${from?.id ?? ""}-${draft.locale}`}
                draft={draft}
                first={first}
                listings={listings}
                languages={[...new Set([...LANGUAGES, draft.locale])].map((code) => ({
                  code,
                  name: languageName(code, locale),
                }))}
                channels={Object.entries(PROVIDER_LABELS).map(([code, name]) => ({ code, name }))}
              />
            </NextIntlClientProvider>
            {chosen ? (
              <May do="template:manage">
                <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
                  <LinkButton
                    href={href({ edit: "new", from: chosen.id })}
                    size="sm"
                    data-testid="add-language"
                  >
                    {te("addLanguage")}
                  </LinkButton>
                  <form action={archiveTemplateAction} className="ms-auto">
                    <input type="hidden" name="id" value={chosen.id} />
                    <ConfirmSubmit
                      title={te("archiveTitle", { name: chosen.name })}
                      body={te(
                        group?.variants.length === 1 && group.rules.some((r) => r.enabled)
                          ? "archiveStops"
                          : "archiveBody",
                      )}
                      confirmLabel={t("archive")}
                      cancelLabel={te("keep")}
                      testId="archive-template"
                    >
                      {t("archive")}
                    </ConfirmSubmit>
                  </form>
                </div>
              </May>
            ) : null}
          </div>
        </Card>
      </div>
    </div>
  );
}
