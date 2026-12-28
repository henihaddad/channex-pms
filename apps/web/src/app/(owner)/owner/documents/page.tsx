import { getLocale, getTranslations } from "next-intl/server";
import type { AgreementRow } from "@pms/db";
import { Card, PageTitle } from "@/components/ui";
import { agreementInWords } from "@/server/agreement-words";
import { guard } from "@/server/guard";
import { fromTo, longDate } from "@/lib/format";
import { loadPortalDocuments } from "../portal.actions";

export async function generateMetadata() {
  const t = await getTranslations("owner");
  return { title: t("nav.documents") };
}

const today = (): string => new Date().toISOString().slice(0, 10);

/** The versions of one agreement, newest first: those to come, the one in force, those before. */
function byTime(versions: AgreementRow[], day: string) {
  const coming = versions.filter((a) => a.effectiveFrom > day);
  const begun = versions.filter((a) => a.effectiveFrom <= day);
  return { coming, now: begun[0] ?? null, before: begun.slice(1) };
}

/**
 * What was agreed, in sentences, and the files the manager shares (spec 17 §17.5; persona: the owner,
 * who should never have to ask what their manager earns).
 */
export default async function OwnerDocuments() {
  const [t, td, locale] = await Promise.all([
    getTranslations("owner"),
    getTranslations("owners.docKind"),
    getLocale(),
  ]);
  const v = await guard(() => loadPortalDocuments());
  const groups = new Map<string, AgreementRow[]>();
  for (const a of v.agreements)
    groups.set(
      a.agreementKey,
      [...(groups.get(a.agreementKey) ?? []), a].sort((x, y) => y.version - x.version),
    );
  const day = today();
  return (
    <div className="flex flex-col gap-4">
      <div>
        <PageTitle>{t("nav.documents")}</PageTitle>
        <p className="mt-1 text-sm text-muted">{t("documentsHint")}</p>
      </div>
      {[...groups].map(([key, versions]) => {
        const { coming, now, before } = byTime(versions, day);
        return (
          <Card
            key={key}
            title={<bdi>{versions[0]?.propertyTitle}</bdi>}
            contentClassName="flex flex-col gap-4"
            data-testid="owner-agreement"
          >
            {now ? <Terms a={now} open={coming.length > 0} /> : null}
            {[...coming].reverse().map((a) => (
              <Terms key={a.id} a={a} coming />
            ))}
            {before.length > 0 ? (
              <details className="text-sm">
                <summary className="cursor-pointer text-muted">{t("earlierTerms")}</summary>
                <div className="mt-3 flex flex-col gap-4">
                  {before.map((a) => (
                    <Terms key={a.id} a={a} />
                  ))}
                </div>
              </details>
            ) : null}
          </Card>
        );
      })}
      <Card title={t("files")}>
        {v.documents.length === 0 ? <p className="text-sm text-muted">{t("noDocuments")}</p> : null}
        <ul className="divide-y divide-border text-sm">
          {v.documents.map((d) => (
            <li key={d.id} className="flex flex-wrap items-baseline gap-x-2 py-2.5">
              <span className="font-semibold">{td.has(d.kind) ? td(d.kind) : td("other")}</span>
              <a
                className="min-w-0 truncate underline underline-offset-2"
                href={d.storageRef}
                download={d.filename}
              >
                <bdi>{d.filename}</bdi>
              </a>
              {d.expiresAt ? (
                <span className="text-muted">
                  {t("expires", { date: longDate(d.expiresAt, locale) })}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

/** `open`: in force until other terms take over, which stand right below; `coming`: not in force yet. */
async function Terms({
  a,
  open = false,
  coming = false,
}: {
  a: AgreementRow;
  open?: boolean;
  coming?: boolean;
}) {
  const [t, locale, lines] = await Promise.all([
    getTranslations("owner"),
    getLocale(),
    agreementInWords(a, "owner"),
  ]);
  return (
    <div className="text-sm">
      <p className="text-muted">
        {a.effectiveTo && !open
          ? fromTo(longDate(a.effectiveFrom, locale), longDate(a.effectiveTo, locale), locale)
          : t(coming ? "agreedFrom" : "agreedSince", { day: longDate(a.effectiveFrom, locale) })}
      </p>
      <ul className="mt-1.5 flex list-disc flex-col gap-1 ps-5">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </div>
  );
}
