import type { ReactNode } from "react";
import { getLocale, getTranslations } from "next-intl/server";
import { Changes } from "@/components/changes";
import { ClientMessages } from "@/components/client-messages";
import { OpportunityList } from "@/components/opportunities/doing";
import { OpportunityGroup } from "@/components/opportunities/group";
import { Presses } from "@/components/opportunities/presses";
import { Card, EmptyState, LinkButton, PageHeader, Stat } from "@/components/ui";
import { amounts } from "@/lib/opportunity-words";
import { guard } from "@/server/guard";
import {
  opportunityView,
  type OpportunityView,
  type PricesElsewhere,
} from "@/server/opportunities";
import { withPermission } from "@/server/with-permission";

const load = withPermission<[], OpportunityView>(
  "ari:read",
  { scope: "organization", audit: false },
  (ctx) => opportunityView(ctx),
);

export async function generateMetadata() {
  const t = await getTranslations("opportunities");
  return { title: t("title") };
}

/**
 * Opportunities (spec 11 §11.8; the owner-operator, `property_manager`, `revenue_manager`): free
 * nights nobody can book, guests who could stay on and channels that would sell, what each is worth
 * at most, one press that does it, the way back, and what came of it.
 */
export default async function OpportunitiesPage() {
  const [t, view] = await Promise.all([getTranslations("opportunities"), guard(() => load())]);
  const { groups, done, prices, can } = view;
  if (view.listings === 0)
    return (
      <Page>
        <Nothing body={t("empty.new")} action={null} />
      </Page>
    );
  return (
    <Page>
      {groups.length + done.length > 0 ? <Stats view={view} /> : null}
      <ClientMessages namespaces={["opportunities", "perPlace"]}>
        <Changes>
          <OpportunityList>
            {groups.map((g) => (
              <OpportunityGroup key={g.kind} group={g} can={can} />
            ))}
            {groups.length === 0 ? (
              <Nothing
                body={t("empty.body")}
                action={<LinkButton href="/calendar">{t("empty.calendar")}</LinkButton>}
              />
            ) : null}
            {prices ? <Prices prices={prices} /> : null}
            {done.length > 0 ? <Presses done={done} now={view.now} can={can} /> : null}
          </OpportunityList>
        </Changes>
      </ClientMessages>
      <p className="max-w-prose text-[13px] leading-relaxed text-muted">{t("source")}</p>
    </Page>
  );
}

async function Page({ children }: { children: ReactNode }) {
  const t = await getTranslations("opportunities");
  return (
    <div className="flex flex-col gap-5" data-testid="opportunities">
      <PageHeader title={t("title")} description={t("lead")} />
      {children}
    </div>
  );
}

async function Nothing({ body, action }: { body: string; action: ReactNode }) {
  const t = await getTranslations("opportunities");
  return (
    <Card>
      <EmptyState
        title={t("empty.title")}
        description={body}
        action={action}
        data-testid="nothing-to-do"
      />
    </Card>
  );
}

/** What is within reach, and what came of what somebody did here before. */
async function Stats({ view: { within, came } }: { view: OpportunityView }) {
  const [t, locale] = await Promise.all([getTranslations("opportunities"), getLocale()]);
  const nights = came.reduce((n, c) => n + c.nights, 0);
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {within.nights > 0 ? (
        <Stat
          label={t("within.label")}
          value={t("upTo", { amount: amounts(within.totals, locale) })}
          hint={t("within.hint", { n: within.nights })}
          testId="within-reach"
        />
      ) : null}
      <Stat
        label={t("came.label")}
        value={nights > 0 ? amounts(came, locale) : "—"}
        hint={nights > 0 ? t("came.hint", { n: nights }) : t("came.none")}
        testId="came-of-it"
      />
    </div>
  );
}

/**
 * Prices are decided elsewhere: smart pricing has a better one for every night, Today has the empty
 * nights of the week. This page says how many wait there and does not list them a second time (OPP-1).
 */
async function Prices({ prices: { tips, off, empty } }: { prices: PricesElsewhere }) {
  const [t, locale] = await Promise.all([getTranslations("opportunities.prices"), getLocale()]);
  const more = amounts(tips.more, locale);
  const rows = [
    tips.nights > 0
      ? {
          key: "tips",
          title: t("tips", { n: tips.nights }),
          sub: more ? t("more", { amount: more }) : t("fill"),
          href: "/calendar/pricing",
          act: t("look"),
        }
      : null,
    empty > 0
      ? {
          key: "empty",
          title: t("empty", { n: empty }),
          sub: t("emptySub"),
          href: "/",
          act: t("today"),
        }
      : null,
    off > 0
      ? {
          key: "off",
          title: t("off", { n: off }),
          sub: t("offSub"),
          href: "/calendar/pricing",
          act: t("switchOn"),
        }
      : null,
  ].filter((r) => r !== null);
  if (rows.length === 0) return null;
  return (
    <Card title={t("title")} data-testid="prices-elsewhere">
      <ul className="divide-y divide-border/70">
        {rows.map((r) => (
          <li
            key={r.key}
            className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 py-3.5 text-sm first:pt-0 last:pb-0"
            data-testid={`prices-${r.key}`}
          >
            <div className="min-w-0 flex-[1_1_17rem]">
              <p className="font-semibold">{r.title}</p>
              <p className="mt-0.5 text-[13px] text-muted">{r.sub}</p>
            </div>
            <LinkButton size="sm" href={r.href}>
              {r.act}
            </LinkButton>
          </li>
        ))}
      </ul>
    </Card>
  );
}
