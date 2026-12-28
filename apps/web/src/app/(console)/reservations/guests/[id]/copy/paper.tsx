import type { ReactNode } from "react";
import { getTranslations } from "next-intl/server";
import { Money } from "@pms/core";
import type { CopiedStay, GuestCopy } from "@pms/db";
import { isRtl } from "@/i18n/direction";
import { channelName } from "@/lib/channels";
import { asWritten, clock, dayThere, dotted, exactMoney, fullDay, instant } from "@/lib/format";
import { codeName } from "@/lib/iso";
import { listWords } from "@/lib/nights";
import type { GuestCopyView } from "@/server/guests";
import { processorName } from "@/server/processor-name";
import { chargeWords } from "../../../[id]/charge-words";
import type { T } from "../../words";
import { underNames } from "./known";

interface Said {
  t: T;
  /** The words of a reservation, for a line on the bill. */
  tr: T;
  locale: string;
  /** "4 October 2026". */
  day: (iso: string) => string;
  /** "4 October 2026, 15:00". */
  at: (iso: string) => string;
}

/** The copy itself, written to the guest in a language of theirs. */
export async function Paper({ view: v, locale }: { view: GuestCopyView; locale: string }) {
  const t = (await getTranslations({ locale, namespace: "guests.paper" })) as unknown as T;
  const tr = (await getTranslations({ locale, namespace: "reservations" })) as unknown as T;
  const day = (iso: string) => fullDay(iso, locale);
  const at = (iso: string) => {
    const when = instant(iso);
    return `${day(dayThere(when, v.timezone))}, ${clock(iso, v.timezone, locale)}`;
  };
  const say: Said = { t, tr, locale, day, at };
  const { copy } = v;
  return (
    <article
      lang={locale}
      dir={isRtl(locale) ? "rtl" : "ltr"}
      className="flex flex-col gap-8 rounded-card border border-border bg-surface p-6 text-sm sm:p-8 print:border-0 print:p-0 print:text-[10pt]"
      data-testid="guest-copy"
    >
      <header>
        <h2 className="text-2xl font-bold">{t("title")}</h2>
        <p className="mt-1 text-muted">{dotted(locale, v.by, at(v.madeAt))}</p>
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
                    listWords(
                      k.countries.map((c) => codeName("region", c, locale)),
                      locale,
                    ),
                  ],
                  [
                    t("language"),
                    listWords(
                      k.languages.map((c) => codeName("language", c, locale)),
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
          <p className="mt-3">
            {t("notWelcome", { date: day(dayThere(instant(copy.notWelcome.since), v.timezone)) })}
            {copy.notWelcome.reason ? (
              <span className="as-written mt-1 block">{copy.notWelcome.reason}</span>
            ) : null}
          </p>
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

const DEPOSITS = new Set(["returned", "kept", "part_kept"]);

function Stay({ s, say }: { s: CopiedStay; say: Said }) {
  const { t, tr, locale, day, at } = say;
  const cash = (amount: string) =>
    exactMoney(Money.parse(amount, s.currency).minor, s.currency, locale);
  const { address: home, company } = s;
  const people = [
    s.adults > 0 && tr("party.adults", { n: s.adults }),
    s.children > 0 && tr("party.children", { n: s.children }),
    s.infants > 0 && t("infants", { n: s.infants }),
  ];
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
          [t("reference"), <bdi key="r">{s.reference}</bdi>],
          [t("channel"), channelName(s.channel, t("direct"))],
          [t("state"), s.status === "confirmed" ? null : t(`states.${s.status}`)],
          [t("bookedAt"), at(s.bookedAt)],
          [t("people"), dotted(locale, ...people)],
          [t("names"), s.guests.length > 0 ? listWords(s.guests, locale) : null],
          [t("expectedAt"), s.expectedAt],
          [t("askedFor"), s.askedFor.length > 0 ? asWritten(locale, ...s.askedFor) : null],
          [
            t("address"),
            home &&
              asWritten(
                locale,
                [home.line, [home.postcode, home.city].filter(Boolean).join(" ")]
                  .filter(Boolean)
                  .join(", "),
              ),
          ],
          [t("company"), company && dotted(locale, company.name, company.number)],
          [t("price"), cash(s.price)],
        ]}
      />
      <Sums
        title={t("bill")}
        lines={s.bill.map((l) => [
          day(l.on),
          chargeWords({ kind: l.kind, description: l.what }, tr),
          cash(l.amount),
        ])}
      />
      <Sums
        title={t("payments")}
        lines={s.payments.map((p) => [
          day(p.on),
          dotted(locale, tr(`money.list.method.${p.how}`), p.reason),
          cash(p.amount),
        ])}
      />
      <Sums
        title={t("deposits")}
        lines={s.deposits
          .filter((d) => DEPOSITS.has(d.state) || d.state === "held")
          .map((d) => [
            t(`deposit.${d.state}`),
            dotted(locale, Number(d.kept) > 0 && t("keptOfIt", { amount: cash(d.kept) }), d.reason),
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

function Sums({ title, lines }: { title: string; lines: Array<[string, string, string]> }) {
  if (lines.length === 0) return null;
  return (
    <table className="mt-3 w-full border-collapse">
      <caption className="mb-1 text-start text-muted">{title}</caption>
      <tbody>
        {lines.map(([when, what, sum], i) => (
          <tr key={i} className="border-t border-border/70 align-top">
            <td className="w-36 py-1 pe-3 sm:w-44">
              <bdi>{when}</bdi>
            </td>
            <td className="py-1 pe-3 wrap-anywhere">{what}</td>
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
  const asked = (stay: Record<string, unknown>): string => {
    const { checkIn, checkOut } = stay;
    return typeof checkIn === "string" && typeof checkOut === "string"
      ? t("from", { arrival: day(checkIn), departure: day(checkOut) })
      : "";
  };
  return (
    <>
      {messages.length > 0 ? (
        <Part title={t("messages")}>
          <ul className="flex flex-col gap-3">
            {messages.map((m, i) => (
              <Written key={i} head={dotted(locale, t(`by.${m.from}`), at(m.at))} text={m.text}>
                {m.files.length > 0 ? t("files", { names: listWords(m.files, locale) }) : null}
              </Written>
            ))}
          </ul>
        </Part>
      ) : null}
      {requests.length > 0 ? (
        <Part title={t("requests")}>
          <ul className="flex flex-col gap-3">
            {requests.map((r, i) => (
              <Written key={i} head={at(r.at)} text={dotted(locale, asked(r.stay), r.answer)} />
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
                head={dotted(locale, r.channel, at(r.at), t("rating", { rating: r.rating / 2 }))}
                text={r.text}
              >
                {r.answer ? t("answer", { text: r.answer }) : null}
                {r.aboutThem.length > 0 ? t("aboutYou", { text: r.aboutThem.join(" ") }) : null}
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
            <p className="mt-3">{t("labels", { names: listWords(labels, locale) })}</p>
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
      <p className="as-written whitespace-pre-wrap wrap-anywhere">{text}</p>
      {children ? <div className="mt-0.5 wrap-anywhere">{children}</div> : null}
    </li>
  );
}

/** What the law wants said beside the data: where it comes from, who has it, for how long. */
async function About({ view: v, say: { t, locale, day } }: { view: GuestCopyView; say: Said }) {
  const { channels: sold, processors, statements } = v.given;
  const takers = await Promise.all(processors.map((p) => processorName(p, locale)));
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
            ? t("comesFromChannels", { names: listWords(sold, locale) })
            : t("comesFromYou")}
        </li>
        <li>{t("usedFor")}</li>
        {names.length > 0 ? <li>{t("givenTo", { names: listWords(names, locale) })}</li> : null}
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
