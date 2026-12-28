import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { Alert, Card, LinkButton, PageHeader } from "@/components/ui";
import { listWords } from "@/lib/nights";
import { guard } from "@/server/guard";
import type { ErasureView } from "@/server/guests";
import { processorName } from "@/server/processor-name";
import { loadErasure } from "../../guests.actions";
import { nameOf, type T } from "../../words";
import { EraseForm } from "./form";

export async function generateMetadata() {
  const t = await getTranslations("guests");
  return { title: t("erase.crumb") };
}

/**
 * Before a guest is erased (spec 08 GST-6; persona: `org_owner`, `org_admin`): what goes, what stays
 * and why, and who else has it, because a guest who asks for this deserves a true answer.
 */
export default async function ErasePage({ params }: { params: Promise<{ id: string }> }) {
  const [{ id }, t, locale] = await Promise.all([params, getTranslations("guests"), getLocale()]);
  const v = await guard(() => loadErasure(id));
  const page = `/reservations/guests/${v.guest.id}`;
  if (v.erasedAt) redirect(page);
  if (v.guest.id !== id) redirect(`${page}/erase`);
  const name = nameOf(v.guest, t);
  const elsewhere = await others(v, t, locale);
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("erase.title", { name })}
        description={t("erase.lead")}
        crumb={[
          { href: "/reservations/guests", label: t("title") },
          { href: page, label: name },
          { label: t("erase.crumb") },
        ]}
        tabs={false}
      />
      {v.holdings.needed.map((why) => (
        <Alert
          key={why}
          tone={why === "to_come" || why === "deposit" ? "error" : "warning"}
          live={false}
          data-testid={`needed-${why}`}
        >
          {t(`erase.needed.${why}`)}
        </Alert>
      ))}
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <Card title={t("erase.goesTitle")}>
          <Lines testId="erase-goes" lines={goes(v, t)} />
        </Card>
        <Card title={t("erase.staysTitle")}>
          <Lines testId="erase-stays" lines={stays(v, t)} />
        </Card>
        <Card title={t("erase.elsewhereTitle")} className="lg:col-span-2">
          <Lines testId="erase-elsewhere" lines={elsewhere} />
        </Card>
      </div>
      {v.possible ? (
        <Card title={t("erase.goTitle")}>
          <div className="flex flex-col gap-4 text-sm">
            {v.barred ? (
              <Alert tone="warning" live={false}>
                {t("erase.barred")}
              </Alert>
            ) : null}
            {v.exportWaiting ? (
              <Alert tone="info" live={false}>
                {t("erase.export")}
              </Alert>
            ) : null}
            <p>{t("erase.copyFirst")}</p>
            <div className="flex flex-wrap items-start gap-3">
              <EraseForm
                id={v.guest.id}
                words={{
                  go: t("erase.go"),
                  going: t("erase.going"),
                  title: t("erase.sure", { name }),
                  body: t("erase.sureBody"),
                  keep: t("erase.keep"),
                }}
              />
              <LinkButton href={page}>{t("erase.back")}</LinkButton>
            </div>
          </div>
        </Card>
      ) : (
        <LinkButton href={page} className="self-start">
          {t("erase.back")}
        </LinkButton>
      )}
    </div>
  );
}

function Lines({ lines, testId }: { lines: ReactNode[]; testId: string }) {
  return (
    <ul className="flex list-disc flex-col gap-1.5 ps-4.5 text-sm" data-testid={testId}>
      {lines.map((line, i) => (
        <li key={i}>{line}</li>
      ))}
    </ul>
  );
}

type Kind = "messages" | "files" | "told" | "arrivalForms" | "reviews" | "notes" | "cards";
const GOES: readonly Kind[] = [
  "messages",
  "files",
  "told",
  "arrivalForms",
  "reviews",
  "notes",
  "cards",
];
const STAYS = ["payments", "invoices", "statements"] as const;

const goes = ({ holdings: h }: ErasureView, t: T): string[] => [
  t("erase.goes.who", { n: h.bookings }),
  ...GOES.filter((kind) => h[kind] > 0).map((kind) => t(`erase.goes.${kind}`, { n: h[kind] })),
];

const stays = ({ holdings: h }: ErasureView, t: T): string[] => [
  t("erase.stays.bookings", { n: h.bookings }),
  ...STAYS.filter((kind) => h[kind] > 0).map((kind) => t(`erase.stays.${kind}`, { n: h[kind] })),
];

/** Who has their data as well: nothing we do reaches there. */
async function others({ holdings: h }: ErasureView, t: T, locale: string): Promise<string[]> {
  const takers = await Promise.all(h.processors.map((p) => processorName(p)));
  return [
    ...(h.channels.length > 0
      ? [t("erase.elsewhere.channels", { names: listWords(h.channels, locale) })]
      : []),
    ...(takers.length > 0
      ? [t("erase.elsewhere.processors", { names: listWords([...new Set(takers)], locale) })]
      : []),
    t("erase.elsewhere.sent"),
    t("erase.elsewhere.words"),
  ];
}
