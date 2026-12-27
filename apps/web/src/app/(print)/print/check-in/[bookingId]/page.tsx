import { getLocale, getTranslations } from "next-intl/server";
import { PrintButton } from "@/components/print-button";
import { RulesText, Signature } from "@/components/rules-text";
import { cn, LinkButton } from "@/components/ui";
import { loadStaySheets } from "@/app/(console)/reservations/check-in/check-in.actions";
import { longDate, moment } from "@/lib/format";
import type { SheetLine, SheetPerson, StaySheets } from "@/server/check-in-sheets";
import { guard } from "@/server/guard";

export async function generateMetadata() {
  const t = await getTranslations("checkInSheets");
  return { title: t("page"), robots: { index: false } };
}

/**
 * What a guest answered, on paper (spec 10 §10.6a; persona: the host at the door): the form the
 * authority wants to see signed, with room to write whatever is still missing, and the house
 * rules as they were signed. In the language of the authority, the English next to it.
 */
export default async function CheckInSheetsPage({
  params,
  searchParams,
}: {
  params: Promise<{ bookingId: string }>;
  searchParams: Promise<{ listing?: string }>;
}) {
  const [{ bookingId }, { listing = "" }] = await Promise.all([params, searchParams]);
  const [sheets, t] = await Promise.all([
    guard(() => loadStaySheets({ propertyId: listing, bookingId })),
    getTranslations("checkInSheets"),
  ]);
  const blank = sheets.people.some((p) => p.lines.some((l) => l.value === null));
  return (
    <div className="mx-auto flex max-w-[210mm] flex-col gap-6 px-4 pt-4 print:max-w-none print:gap-0 print:p-0">
      <div className="flex flex-wrap items-center gap-3 print:hidden">
        <LinkButton href={`/reservations/${bookingId}`} size="sm" variant="secondary">
          {t("back")}
        </LinkButton>
        <p className="min-w-0 flex-1 basis-60 text-xs text-muted">
          {sheets.forgotten ? t("forgotten") : blank ? t("blank") : t("hint")}
        </p>
        <PrintButton label={t("print")} />
      </div>
      {sheets.ownPages
        ? sheets.people.map((p, i) => (
            <Paper key={p.id} first={i === 0} lang={sheets.lang}>
              <Heading sheets={sheets} />
              <Lines lines={sheets.stay} />
              <Person person={p} signature={sheets.signature} only />
            </Paper>
          ))
        : sheets.people.length > 0 && (
            <Paper first lang={sheets.lang}>
              <Heading sheets={sheets} />
              <Lines lines={sheets.stay} />
              {sheets.people.map((p) => (
                <Person key={p.id} person={p} signature={sheets.signature} />
              ))}
            </Paper>
          )}
      {sheets.agreement ? (
        <Agreement agreement={sheets.agreement} first={sheets.people.length === 0} />
      ) : sheets.people.length === 0 ? (
        <Paper first>
          <p className="text-sm">{sheets.forgotten ? t("forgotten") : t("nothing")}</p>
        </Paper>
      ) : null}
    </div>
  );
}

function Paper({
  first,
  lang,
  children,
}: {
  first: boolean;
  lang?: string;
  children: React.ReactNode;
}) {
  return (
    <article
      {...(lang ? { lang, dir: "ltr" } : {})}
      className={cn(
        "flex flex-col gap-6 rounded-sm bg-snow p-6 shadow-surface sm:p-[15mm] print:rounded-none print:p-0 print:shadow-none",
        !first && "print:break-before-page",
      )}
      data-testid="sheet"
    >
      {children}
    </article>
  );
}

const English = ({ children }: { children: string | null }) =>
  children ? (
    <span lang="en" className="font-normal text-muted italic">
      {children}
    </span>
  ) : null;

function Heading({ sheets }: { sheets: StaySheets }) {
  return (
    <header className="flex items-baseline justify-between gap-4 border-b-2 border-foreground pb-3">
      <h1 className="font-display text-xl font-bold">
        {sheets.title.label}
        {sheets.title.english ? (
          <span className="block font-sans text-xs">
            <English>{sheets.title.english}</English>
          </span>
        ) : null}
      </h1>
      {sheets.authority === "police_form" || !sheets.authorityName ? null : (
        <span className="text-sm font-semibold text-muted">{sheets.authorityName}</span>
      )}
    </header>
  );
}

/** Labels over their answers; where nobody has answered there is a line to write on. */
function Lines({ lines }: { lines: readonly SheetLine[] }) {
  return (
    <dl className="grid grid-cols-2 gap-x-8 gap-y-3 sm:grid-cols-3 print:grid-cols-3">
      {lines.map((l, i) => (
        <div key={i} className="min-w-0 break-inside-avoid">
          <dt className="text-[11px] leading-tight font-semibold">
            {l.label}
            {l.english && l.english !== l.label ? (
              <>
                {" / "}
                <English>{l.english}</English>
              </>
            ) : null}
          </dt>
          <dd
            className={cn(
              "mt-0.5 min-h-6 border-b text-sm break-words",
              l.value === null ? "border-foreground" : "border-border",
            )}
            data-empty={l.value === null || undefined}
          >
            <bdi>{l.value}</bdi>
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Person({
  person: p,
  signature,
  only = false,
}: {
  person: SheetPerson;
  signature: SheetLine;
  /** The form is a paper of its own: no number, the space goes to the signature. */
  only?: boolean;
}) {
  return (
    <section className="flex break-inside-avoid flex-col gap-3" data-testid="sheet-person">
      {only ? null : (
        <h2 className="text-sm font-bold">
          {p.title.label} {p.title.value}{" "}
          {p.title.english && p.title.english !== p.title.label ? (
            <English>{`${p.title.english} ${p.title.value ?? ""}`}</English>
          ) : null}
        </h2>
      )}
      <Lines lines={p.children ? [...p.lines, p.children] : p.lines} />
      {p.signs ? (
        <div className={cn("flex items-end gap-3", only ? "mt-10" : "mt-4")}>
          <span className="text-[11px] font-semibold">
            {signature.label}
            {signature.english && signature.english !== signature.label ? (
              <>
                {" / "}
                <English>{signature.english}</English>
              </>
            ) : null}
          </span>
          <span className="h-10 w-72 border-b border-foreground" />
        </div>
      ) : null}
    </section>
  );
}

/** The rules as the guest read them, and everything that says who signed them and when. */
async function Agreement({
  agreement: a,
  first,
}: {
  agreement: NonNullable<StaySheets["agreement"]>;
  first: boolean;
}) {
  const [t, locale] = await Promise.all([getTranslations("checkInSheets"), getLocale()]);
  const facts: Array<[string, string | null]> = [
    [t("signedAt"), moment(a.signedAt, a.timezone, locale)],
    [
      t("signedFor"),
      t("fromTo", {
        from: longDate(a.arrivalDate, locale),
        to: longDate(a.departureDate, locale),
      }),
    ],
    [t("ip"), a.ip],
    [t("browser"), a.userAgent],
    [t("hash"), a.hash],
  ];
  return (
    <Paper first={first}>
      <header className="flex flex-wrap items-baseline justify-between gap-x-4 border-b-2 border-foreground pb-3">
        <h1 className="font-display text-xl font-bold">{t("agreement")}</h1>
        <span className="text-sm text-muted">
          <bdi>{a.property}</bdi> · <bdi>{a.reference}</bdi>
        </span>
      </header>
      <RulesText text={a.text} locale={a.locale} />
      <section className="flex break-inside-avoid flex-col gap-4 border-t border-border pt-4 text-sm">
        <div>
          {a.signature ? (
            <Signature path={a.signature} label={t("signatureOf", { name: a.signer })} />
          ) : null}
          <p className="font-semibold">
            <bdi>{a.signer}</bdi>
          </p>
          {a.signature ? null : <p className="text-xs text-muted">{t("typed")}</p>}
        </div>
        <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-6 gap-y-1 text-xs">
          {facts.map(([label, value]) =>
            value ? (
              <div key={label} className="contents">
                <dt className="text-muted">{label}</dt>
                <dd className="break-words">
                  <bdi>{value}</bdi>
                </dd>
              </div>
            ) : null,
          )}
        </dl>
      </section>
    </Paper>
  );
}
