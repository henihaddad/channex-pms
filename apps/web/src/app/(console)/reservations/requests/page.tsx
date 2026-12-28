import { WhenOpen } from "@/components/doors";
import Link from "@/components/link";
import { getTranslations } from "next-intl/server";
import { Button, Card, EmptyState, LinkButton, PageHeader, Select } from "@/components/ui";
import { guard, partOf } from "@/server/guard";
import { RequestCard } from "./request-card";
import { listRequests, loadGuestWords } from "./requests.actions";

export async function generateMetadata() {
  const t = await getTranslations("inbox");
  return { title: t("requests") };
}

/** Airbnb requests waiting on the host (spec 09 §9.8): inquiries, reservation requests, alterations, oldest deadline first. */
export default async function RequestsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const sp = await searchParams;
  const t = await getTranslations("inbox");
  const { rows, properties } = await guard(() =>
    listRequests({ state: sp.state === "all" ? "all" : "open", propertyId: sp.property ?? null }),
  );
  const threads = rows.flatMap((r) => (r.threadId ? [r.threadId] : []));
  // whoever may not read messages decides without the guest's words
  const words = (threads.length > 0 && (await partOf(() => loadGuestWords(threads)))) || {};
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={t("requests")} description={t("noRequestsHint")} />
      <form className="flex flex-wrap items-end gap-2 text-xs">
        <Select
          name="property"
          defaultValue={sp.property ?? ""}
          size="sm"
          aria-label={t("propertyFilter")}
        >
          <option value="">{t("allProperties")}</option>
          {properties.map((p) => (
            <option key={p.id} value={p.id}>
              {p.title}
            </option>
          ))}
        </Select>
        <Select
          name="state"
          defaultValue={sp.state ?? "open"}
          size="sm"
          aria-label={t("requestStateFilter")}
        >
          <option value="open">{t("requestStates.open")}</option>
          <option value="all">{t("anyState")}</option>
        </Select>
        <Button type="submit" variant="secondary" size="sm">
          {t("filter")}
        </Button>
      </form>
      {rows.length === 0 ? (
        <EmptyState
          title={t("noRequests")}
          description={sp.state === "all" ? undefined : t("noRequestsOpenHint")}
          action={
            sp.state === "all" ? null : (
              <LinkButton href="/reservations/requests?state=all" variant="secondary" size="sm">
                {t("showAllRequests")}
              </LinkButton>
            )
          }
        />
      ) : (
        rows.map((r) => (
          <Card key={r.id} data-testid="request-row" data-state={r.state}>
            <RequestCard r={r}>
              {r.threadId ? (
                <WhenOpen href="/inbox">
                  <div className="my-1 max-w-2xl rounded-2xl bg-default px-4 py-2.5">
                    {words[r.threadId] ? (
                      <p className="line-clamp-3" dir="auto" data-testid="request-words">
                        {words[r.threadId]}
                      </p>
                    ) : null}
                    <Link
                      href={`/inbox?view=all&thread=${r.threadId}`}
                      className="text-[13px] font-semibold text-accent hover:underline"
                    >
                      {t("openConversation")}
                    </Link>
                  </div>
                </WhenOpen>
              ) : null}
            </RequestCard>
          </Card>
        ))
      )}
    </div>
  );
}
