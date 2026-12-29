import type { ReactNode } from "react";
import { getTranslations } from "next-intl/server";
import { inTurn, type CopiedStay, type GuestCopy } from "@pms/db";
import { Money } from "@pms/core";
import { RTL_LOCALES } from "@/i18n/request";
import {
  asWritten,
  channelLabel,
  clock,
  countryName,
  dateThere,
  exactMoney,
  languageName,
  listed,
  written,
} from "@/lib/format";
import { chargeLabel } from "@/lib/stay-price";
import type { GuestCopyView } from "@/server/guests";
import { processorName } from "@/server/processor-name";
import { partyWords } from "../../../words";
import type { T } from "../../words";
import { underNames } from "./known";

/** The words and the calendar of whoever the copy is written to. */
interface Said {
  t: T;
  /** The words of a reservation, for how it was paid. */
  tr: T;
  /** The words of a price, for a line on the bill. */
  tp: T;
  locale: string;
  /** "4 October 2026". */
  day: (iso: string) => string;
  /** "4 October 2026, 15:00". */
  at: (iso: string) => string;
}

const dotted = (...parts: ReadonlyArray<string | false | null | undefined>): string =>
  parts.filter(Boolean).join(" · ");

/** The copy itself, written to the guest in a language of theirs. */
export async function Paper({ view: v, locale }: { view: GuestCopyView; locale: string }) {
  const [t, tr, tp] = (await inTurn(
    ["guests.paper", "reservations", "stayPrice"].map(
      (namespace) => () => getTranslations({ locale, namespace }),
    ),
  )) as unknown as [T, T, T];
  const day = (iso: string) =>
    written(
      new Date(`${iso}T00:00:00Z`),
      { day: "numeric", month: "long", year: "numeric" },
      locale,
    );
  const at = (iso: string) => `${day(dateThere(iso, v.zone))}, ${clock(iso, v.zone, locale)}`;
  const say: Said = { t, tr, tp, locale, day, at };
  const { copy } = v;
  return (
    <article
      lang={locale}
      dir={RTL_LOCALES.has(locale) ? "rtl" : "ltr"}
      className="flex flex-col gap-8 rounded-card border border-border bg-surface p-6 text-sm sm:p-8 print:border-0 print:p-0 print:text-[10pt]"
      data-testid="guest-copy"
    >
      <header>
        <h2 className="font-display text-2xl font-bold">{t("title")}</h2>
        <p className="mt-1 text-muted">
          <bdi>{v.by}</bdi> · {at(v.madeAt)}
        </p>
      </header>
      <Part title={t("you")}>
        <ul className="flex flex-col gap-3">
          {underNames(copy.known).map((k) => (
            <li key={k.name}>
              <bdi className="font-semibold">{k.name}</bdi>
              <Rows
                rows={[
                  [t("email"), lines(k.emails)],
                  [t("phone"), lines(k.phones)],
                  [
                    t("country"),
                    listed(
                      k.countries.map((c) => countryName(c, locale)),
                      locale,
                    ),
                  ],
                  [
                    t("language"),
                    listed(
                      k.languages.map((c) => languageName(c, locale)),
                      locale,
                    ),
                  ],
                ]}
              />
            </li>
          ))}
        </ul>
        <News news={copy.news} say={say} />
        {copy.notWelcome ? (
          <div className="mt-3">
            <p>{t("notWelcome", { date: day(dateThere(copy.notWelcome.since, v.zone)) })}</p>
            {copy.notWelcome.reason ? (
              <p dir="auto" className="mt-1 whitespace-pre-wrap wrap-anywhere">
                {copy.notWelcome.reason}
              </p>
            ) : null}
          </div>
        ) : null}
      </Part>
      {copy.stays.length > 0 ? (
        <Part title={t("stays", { n: copy.stays.length })}>
          <div className="flex flex-col gap-6">
            {copy.stays.map((s) => (
              <Stay key={s.reference} s={s} say={say} />
            ))}
          </div>
        </Part>
      ) : null}
      <Words copy={copy} say={say} />
      <About view={v} say={say} />
    </article>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-3 border-b border-border pb-1.5 text-lg font-bold">{title}</h3>
      {children}
    </section>
  );
}

/** One under the other, as they are: an address is nothing to break into a sentence. */
const lines = (all: readonly string[]): ReactNode =>
  all.length > 0
    ? all.map((one) => (
        <span key={one} className="block">
          <bdi>{one}</bdi>
        </span>
      ))
    : null;

type Row = readonly [label: string, value: ReactNode];

/** Only what there is: an empty line says nothing about anybody. */
function Rows({ rows }: { rows: readonly Row[] }) {
  const known = rows.filter(([, value]) => value !== null && value !== undefined && value !== "");
  if (known.length === 0) return null;
  return (
    <dl className="mt-1 grid grid-cols-[minmax(0,7.5rem)_minmax(0,1fr)] gap-x-4 gap-y-1 sm:grid-cols-[minmax(0,10rem)_minmax(0,1fr)]">
      {known.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted">{label}</dt>
          <dd className="min-w-0 wrap-anywhere">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function News({ news, say: { t, at } }: { news: GuestCopy["news"]; say: Said }) {
  if (!news.agreedOn && !news.refusedOn) return null;
  return (
    <div className="mt-3">
      {news.agreedOn ? <p>{t("newsYes", { date: at(news.agreedOn) })}</p> : null}
      {news.refusedOn ? <p>{t("newsNo", { date: at(news.refusedOn) })}</p> : null}
    </div>
  );
}

const minorOf = (amount: string, currency: string): number => Money.parse(amount, currency).minor;

/** Where they live, as they wrote it: "Rua da Rosa 12, 1200-385 Lisbon". */
const homeOf = ({ line, postcode, city }: NonNullable<CopiedStay["address"]>): string =>
  [line, [postcode, city].filter(Boolean).join(" ")].filter(Boolean).join(", ");

function Stay({ s, say }: { s: CopiedStay; say: Said }) {
  const { t, tr, tp, locale, day, at } = say;
  const cash = (amount: string) => exactMoney(minorOf(amount, s.currency), s.currency, locale);
  const billed = (l: CopiedStay["bill"][number]): string =>
    l.kind === "room"
      ? tr("folio.kinds.room")
      : chargeLabel(
          { kind: l.kind, description: l.what, amountMinor: minorOf(l.amount, s.currency) },
          s.currency,
          tp,
          locale,
        );
  return (
    <div className="break-inside-avoid-page">
      <h4 className="font-semibold">
        <bdi>{s.property}</bdi>
        <span className="block font-normal">
          {t("from", { arrival: day(s.arrival), departure: day(s.departure) })}
        </span>
      </h4>
      <Rows
        rows={[
          [t("reference"), <bdi key="reference">{s.reference}</bdi>],
          [t("channel"), channelLabel(s.channel, t("direct"))],
          [t("state"), s.status === "confirmed" ? null : t(`states.${s.status}`)],
          [t("bookedAt"), at(s.bookedAt)],
          [
            t("people"),
            dotted(
              partyWords(s.adults, s.children, tr),
              s.infants > 0 && t("infants", { n: s.infants }),
            ),
          ],
          [t("names"), listed(s.guests, locale)],
          [t("expectedAt"), s.expectedAt],
          [t("askedFor"), s.askedFor.length > 0 && asWritten(s.askedFor, locale)],
          [t("address"), s.address && asWritten([homeOf(s.address)], locale)],
          [
            t("company"),
            s.company &&
              asWritten(
                [s.company.name, s.company.number].filter((said) => said !== undefined),
                locale,
              ),
          ],
          [t("price"), cash(s.price)],
        ].map(([label, value]) => [label as string, value || null] as const)}
      />
      <Sums title={t("bill")} lines={s.bill.map((l) => [day(l.on), billed(l), cash(l.amount)])} />
      <Sums
        title={t("asked")}
        lines={s.asked.map((a) => [
          day(a.by),
          dotted(a.what, a.note, t(`askedState.${a.state}`)),
          cash(a.amount),
        ])}
      />
      <Sums
        title={t("payments")}
        lines={s.payments.map((p) => [
          day(p.on),
          dotted(tr(`folio.methods.${p.how}`), p.reason),
          cash(p.amount),
        ])}
      />
      <Sums
        title={t("deposits")}
        lines={s.deposits
          .filter((d) => d.on !== null)
          .map((d) => [
            day(d.on!),
            dotted(
              t(`deposit.${d.state}`),
              d.state === "part_kept" && t("keptOfIt", { amount: cash(d.kept) }),
              d.reason,
            ),
            cash(d.amount),
          ])}
      />
      <Sums
        title={t("invoices")}
        lines={s.invoices.map((i) => [day(i.on), i.number, cash(i.amount)])}
      />
      <Sums
        title={t("cards")}
        lines={s.cards.map((c) => [
          c.card,
          c.keptSince ? t("cardKept", { date: at(c.keptSince) }) : t("cardOnce"),
          c.expiry ?? "",
        ])}
      />
    </div>
  );
}

/** A small table with a line for each sum: when, what for, how much. */
function Sums({ title, lines: sums }: { title: string; lines: Array<[string, string, string]> }) {
  if (sums.length === 0) return null;
  return (
    <table className="mt-3 w-full border-collapse">
      <caption className="mb-1 text-start text-muted">{title}</caption>
      <tbody>
        {sums.map(([when, what, sum], i) => (
          <tr key={i} className="border-t border-border/70 align-top">
            <td className="w-36 py-1 pe-3 sm:w-44">
              <bdi>{when}</bdi>
            </td>
            <td className="py-1 pe-3 wrap-anywhere">
              <bdi>{what}</bdi>
            </td>
            <td className="py-1 text-end whitespace-nowrap tabular-nums">
              <bdi>{sum}</bdi>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** What was written: by the guest, to the guest, and about the guest. */
function Words({ copy, say }: { copy: GuestCopy; say: Said }) {
  const { t, locale, day, at } = say;
  const { messages, requests, reviews, notes, labels } = copy;
  const asked = ({ checkIn, checkOut }: Record<string, unknown>): string | null =>
    typeof checkIn === "string" && typeof checkOut === "string"
      ? t("from", { arrival: day(checkIn), departure: day(checkOut) })
      : null;
  return (
    <>
      {messages.length > 0 ? (
        <Part title={t("messages")}>
          <ul className="flex flex-col gap-3">
            {messages.map((m, i) => (
              <Written key={i} head={dotted(t(`by.${m.from}`), at(m.at))} text={m.text}>
                {m.files.length > 0 ? t("files", { names: listed(m.files, locale) }) : null}
              </Written>
            ))}
          </ul>
        </Part>
      ) : null}
      {requests.length > 0 ? (
        <Part title={t("requests")}>
          <ul className="flex flex-col gap-3">
            {requests.map((r, i) => (
              <Written key={i} head={at(r.at)} text={dotted(asked(r.stay), r.answer)} />
            ))}
          </ul>
        </Part>
      ) : null}
      {reviews.length > 0 ? (
        <Part title={t("reviews")}>
          <ul className="flex flex-col gap-3">
            {reviews.map((r, i) => (
              <Written
                key={i}
                head={dotted(r.channel, at(r.at), t("rating", { rating: r.rating / 2 }))}
                text={r.text}
              >
                {r.answer ? <p>{t("answer", { text: r.answer })}</p> : null}
                {r.aboutThem.length > 0 ? (
                  <p>{t("aboutYou", { text: r.aboutThem.join(" ") })}</p>
                ) : null}
              </Written>
            ))}
          </ul>
        </Part>
      ) : null}
      {notes.length > 0 || labels.length > 0 ? (
        <Part title={t("notes")}>
          <ul className="flex flex-col gap-3">
            {notes.map((n, i) => (
              <Written key={i} head={at(n.at)} text={n.text} />
            ))}
          </ul>
          {labels.length > 0 ? (
            <p className="mt-3">{t("labels", { names: listed(labels, locale) })}</p>
          ) : null}
        </Part>
      ) : null}
    </>
  );
}

function Written({ head, text, children }: { head: string; text: string; children?: ReactNode }) {
  return (
    <li>
      <p className="text-xs text-muted">{head}</p>
      <p dir="auto" className="whitespace-pre-wrap wrap-anywhere">
        {text}
      </p>
      {children ? <div className="mt-0.5 wrap-anywhere">{children}</div> : null}
    </li>
  );
}

/** What the law wants said beside the data: where it comes from, who has it, for how long. */
async function About({ view: v, say: { t, locale, day } }: { view: GuestCopyView; say: Said }) {
  const { channels: sold, processors, statements } = v.given;
  const takers = await inTurn(processors.map((p) => () => processorName(p, locale)));
  const names = [
    ...sold,
    ...(sold.length > 0 ? ["Channex"] : []),
    ...new Set(takers),
    ...(statements > 0 ? [t("owners")] : []),
  ];
  const { guests: months, until } = v.kept;
  return (
    <Part title={t("aboutTitle")}>
      <ul className="flex list-disc flex-col gap-1.5 ps-4.5">
        <li>
          {sold.length > 0
            ? t("comesFromChannels", { names: listed(sold, locale) })
            : t("comesFromYou")}
        </li>
        <li>{t("usedFor")}</li>
        {names.length > 0 ? <li>{t("givenTo", { names: listed(names, locale) })}</li> : null}
        <li>
          {typeof months === "number" && until
            ? t("keptUntil", { date: day(until) })
            : t("keptOpen")}
        </li>
        <li>{t("rights", { host: v.by })}</li>
      </ul>
    </Part>
  );
}
