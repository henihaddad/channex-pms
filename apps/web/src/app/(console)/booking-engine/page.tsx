import Link from "@/components/link";
import { getLocale, getTranslations } from "next-intl/server";
import { rawRows, sql } from "@pms/db";
import { guard } from "@/server/guard";
import { withPermission } from "@/server/with-permission";
import { Card, LinkButton, PageHeader, TBody, THead, Table, Td, Th, Tr } from "@/components/ui";
import { money, percent } from "@/lib/format";

/** What a channel would have taken on the same revenue (the "commission saved" column). */
const COMMISSION_BPS = 1500;

export async function generateMetadata() {
  const t = await getTranslations("engine");
  return { title: t("index") };
}

interface Row {
  id: string;
  title: string;
  enabled: boolean;
  holds: number;
  direct: number;
  saved: number;
  currency: string;
}

const loadIndex = withPermission<[], Row[]>(
  "channel:read",
  { scope: "organization", audit: false },
  async (ctx) =>
    rawRows<Row>(
      ctx.tx,
      sql`select p.id, p.title, p.currency, coalesce(s.enabled, false) as enabled,
            (select count(*)::int from booking_hold h where h.property_id = p.id and h.state = 'held' and h.expires_at > now()) as holds,
            (select count(*)::int from booking b where b.property_id = p.id and b.ota_name = 'direct' and b.status <> 'cancelled' and b.created_at > now() - interval '90 days') as direct,
            (select coalesce(sum(b.total_amount_minor), 0)::bigint * ${COMMISSION_BPS} / 10000 from booking b where b.property_id = p.id and b.ota_name = 'direct' and b.status <> 'cancelled' and b.created_at > now() - interval '90 days') as saved
          from property p left join booking_engine_settings s on s.property_id = p.id
          where p.archived_at is null order by p.title`,
    ),
);

/** Portfolio view of the direct channel: which listings sell direct, live holds, bookings and the commission they did not pay (spec 10 §10.8). */
export default async function BookingEngineIndexPage() {
  const rows = await guard(() => loadIndex());
  const [t, tp, locale] = await Promise.all([
    getTranslations("engine"),
    getTranslations("paymentPlans"),
    getLocale(),
  ]);
  return (
    <div className="space-y-4">
      <PageHeader
        title={t("index")}
        actions={
          <LinkButton
            href="/financials/payment-plans"
            variant="secondary"
            data-testid="payment-plans-link"
          >
            {tp("title")}
          </LinkButton>
        }
      />
      <Card>
        <Table data-testid="engine-index">
          <THead>
            <Tr className="hover:bg-transparent">
              <Th>{t("property")}</Th>
              <Th>{t("state")}</Th>
              <Th className="text-end">{t("holdsLive")}</Th>
              <Th className="text-end">{t("directBookings")}</Th>
              <Th className="text-end">{t("commissionSaved")}</Th>
            </Tr>
          </THead>
          <TBody>
            {rows.map((r) => (
              <Tr key={r.id} data-testid="engine-row" data-enabled={r.enabled ? "1" : "0"}>
                <Td>
                  <Link href={`/properties/${r.id}/booking-engine`} className="underline">
                    {r.title}
                  </Link>
                </Td>
                <Td>{r.enabled ? t("enabled") : t("disabled")}</Td>
                <Td className="text-end tabular-nums">{r.holds}</Td>
                <Td className="text-end tabular-nums">{r.direct}</Td>
                <Td className="text-end tabular-nums">
                  {money(Number(r.saved), r.currency, locale)}
                </Td>
              </Tr>
            ))}
          </TBody>
        </Table>
        <p className="mt-2 text-xs text-muted">
          {t("commissionNote", { pct: percent(COMMISSION_BPS / 10_000, { locale }) })}
        </p>
      </Card>
    </div>
  );
}
