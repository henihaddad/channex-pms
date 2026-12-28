import { getLocale, getTranslations } from "next-intl/server";
import { Dots } from "@/components/dots";
import { Stars } from "@/components/stars";
import { Card, PageTitle } from "@/components/ui";
import { guard } from "@/server/guard";
import { channelLabel, longDate } from "@/lib/format";
import { loadPortalReviews } from "../portal.actions";

export async function generateMetadata() {
  const t = await getTranslations("owner");
  return { title: t("nav.reviews") };
}

/** What guests wrote about the owner's homes (spec 17 §17.5; persona: the owner). */
export default async function OwnerReviews() {
  const [t, locale] = await Promise.all([getTranslations("owner"), getLocale()]);
  const rows = await guard(() => loadPortalReviews());
  return (
    <div className="flex flex-col gap-4">
      <div>
        <PageTitle>{t("nav.reviews")}</PageTitle>
        <p className="mt-1 text-sm text-muted">{t("reviewsHint")}</p>
      </div>
      <Card>
        {rows.length === 0 ? <p className="text-sm text-muted">{t("noReviews")}</p> : null}
        <ul className="divide-y divide-border">
          {rows.map((r) => (
            <li key={r.id} className="py-4 first:pt-0 last:pb-0" data-testid="owner-review">
              <p className="flex flex-wrap items-center gap-x-2 text-sm">
                <Stars rating={r.rating} />
                <strong>{t("ratingOutOf10", { rating: r.rating })}</strong>
                <span className="text-muted">
                  <Dots
                    parts={[
                      r.propertyTitle,
                      channelLabel(r.ota, t("direct")),
                      longDate(r.day, locale),
                    ]}
                  />
                </span>
              </p>
              {r.body ? (
                <p className="mt-1.5 whitespace-pre-line" dir="auto">
                  {r.body}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
