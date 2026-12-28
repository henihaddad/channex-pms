import { getLocale, getTranslations } from "next-intl/server";
import { ClientMessages } from "@/components/client-messages";
import { Dotted } from "@/components/dotted";
import Link from "@/components/link";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { exactMoney, nightsBetween, stay } from "@/lib/format";
import { guard } from "@/server/guard";
import { AutoRefresh } from "../../auto-refresh";
import { AnsweredBy, Outcome, RequestCard } from "./request-card";
import { loadRequests } from "./requests.actions";

export async function generateMetadata() {
  const t = await getTranslations("requests");
  return { title: t("title") };
}

/**
 * Airbnb guests who ask before they book (spec 09 §9.12), the one whose time ends first on top,
 * and below what became of the latest others. Persona: the reservations agent.
 */
export default async function RequestsPage() {
  const [t, locale] = await Promise.all([getTranslations("requests"), getLocale()]);
  const { waiting, answered, mayAnswer } = await guard(() => loadRequests());
  const sending = waiting.some((r) => r.state === "deciding");
  return (
    <ClientMessages namespaces={["requests", "perPlace"]}>
      <div className="flex flex-col gap-5">
        {/* an answer on its way is watched; otherwise a new request shows within a minute */}
        <AutoRefresh everyMs={sending ? 3_000 : 60_000} />
        <PageHeader title={t("title")} description={t("lead")} />
        {waiting.length === 0 ? (
          <EmptyState title={t("empty.title")} description={t("empty.lead")} />
        ) : (
          <ul className="flex flex-col gap-4">
            {waiting.map((r) => (
              <li key={r.id} data-testid="request-row" data-state={r.state}>
                <RequestCard r={r} mayAnswer={mayAnswer} />
              </li>
            ))}
          </ul>
        )}
        {answered.length > 0 ? (
          <Card title={t("answered")}>
            <ul className="divide-y divide-border">
              {answered.map((r) => {
                const href = r.bookingId
                  ? `/reservations/${r.bookingId}`
                  : r.threadId
                    ? `/inbox?view=all&thread=${r.threadId}`
                    : null;
                const guest = <bdi>{r.guest ?? t("someone")}</bdi>;
                return (
                  <li
                    key={r.id}
                    className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1.5 py-3 first:pt-0 last:pb-0"
                    data-testid="request-row"
                    data-state={r.state}
                  >
                    <div className="min-w-0 text-sm">
                      <p className="font-semibold">
                        {href ? (
                          <Link href={href} className="hover:underline">
                            {guest}
                          </Link>
                        ) : (
                          guest
                        )}
                      </p>
                      <p className="text-muted">
                        <Dotted
                          parts={[
                            r.place,
                            r.from && r.to ? stay(r.from, r.to, locale) : null,
                            r.from && r.to ? t("nights", { n: nightsBetween(r.from, r.to) }) : null,
                            r.worthMinor === null
                              ? null
                              : exactMoney(r.worthMinor, r.currency, locale),
                          ]}
                        />
                      </p>
                    </div>
                    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted sm:justify-end">
                      <Outcome r={r} />
                      <AnsweredBy r={r} />
                    </p>
                  </li>
                );
              })}
            </ul>
          </Card>
        ) : null}
      </div>
    </ClientMessages>
  );
}
