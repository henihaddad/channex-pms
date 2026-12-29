import { Dotted } from "@/components/dotted";
import Link from "@/components/link";
import { Stars } from "@/components/stars";
import { Card, Chip } from "@/components/ui";
import { channelLabel } from "@/lib/format";
import type { GuestPart } from "./part";

/** What they thought of their stays, and what was answered. */
export function GuestReviews({ v, t, on, className }: GuestPart) {
  if (!v.reviews || v.reviews.length === 0) return null;
  return (
    <Card title={t("reviews.title")} className={className} data-testid="guest-reviews">
      <ul className="flex flex-col divide-y divide-border/70 text-sm">
        {v.reviews.map((r) => (
          <li key={r.id} className="flex flex-col gap-1.5 py-3 first:pt-0 last:pb-0">
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <Stars rating={r.rating} />
              <span className="sr-only">{t("one.rating", { rating: r.rating / 2 })}</span>
              <span className="text-xs text-muted">
                <Dotted parts={[channelLabel(r.ota), on(r.at), r.stay?.propertyTitle]} />
              </span>
            </span>
            {r.text ? (
              <p dir="auto" className="whitespace-pre-wrap wrap-anywhere">
                {r.text}
              </p>
            ) : (
              <p className="text-muted">{t(r.hidden ? "reviews.hidden" : "reviews.noWords")}</p>
            )}
            {r.answer ? (
              <div className="border-s-2 border-border ps-3 text-muted">
                <p className="text-xs font-semibold">{t("reviews.answer")}</p>
                <p dir="auto" className="whitespace-pre-wrap wrap-anywhere">
                  {r.answer}
                </p>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** Every conversation with them, on whichever channel. */
export function GuestTalks({ v, t, on, className }: GuestPart) {
  if (!v.talks || v.talks.length === 0) return null;
  return (
    <Card title={t("talks.title")} className={className} data-testid="guest-talks">
      <ul className="flex flex-col gap-2 text-sm">
        {v.talks.map((k) => (
          <li key={k.threadId} className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Link
              href={`/inbox?view=all&thread=${k.threadId}`}
              className="font-semibold hover:underline"
            >
              <Dotted parts={[channelLabel(k.provider, t("direct")), k.propertyTitle]} />
            </Link>
            <span className="text-xs text-muted">
              {k.lastAt ? t("talks.last", { date: on(k.lastAt) }) : t("talks.empty")}
            </span>
            {k.unread > 0 ? (
              <Chip size="sm" color="warning">
                {t("talks.unread", { n: k.unread })}
              </Chip>
            ) : null}
          </li>
        ))}
      </ul>
    </Card>
  );
}
