import { getLocale, getTranslations } from "next-intl/server";
import type { ConnectionRow } from "@pms/db";
import Link from "@/components/link";
import { Alert, SubmitButton } from "@/components/ui";
import { moment } from "@/lib/format";
import { AutoRefresh } from "../../auto-refresh";
import { askEarlierAction } from "../channels.actions";

/**
 * CH-11: what became of the stays a channel had before it was connected. Until they are here their
 * nights look free, so a channel that does not hand them over is said as loudly as one that fails.
 */
export async function EarlierStays({
  connection: c,
  timeZone,
  channel,
  mayAsk,
}: {
  connection: ConnectionRow;
  /** The clock of the listing. */
  timeZone: string;
  channel: string;
  mayAsk: boolean;
}) {
  const [t, locale] = await Promise.all([getTranslations("channels.earlier"), getLocale()]);
  const calendar = (
    <Link
      href={`/calendar?propertyId=${c.propertyId}`}
      className="font-medium underline underline-offset-4"
    >
      {t("calendar")}
    </Link>
  );
  const ask = (label: string) =>
    mayAsk ? (
      <form action={askEarlierAction}>
        <input type="hidden" name="connectionId" value={c.id} />
        <SubmitButton size="sm" variant="secondary" testId="ask-earlier">
          {label}
        </SubmitButton>
      </form>
    ) : null;
  const said = (
    <div
      className="mt-3 text-sm"
      data-testid="earlier-stays"
      data-state={c.earlierState ?? "never"}
    >
      {c.earlierState === "refused" ? (
        <Alert tone="error" title={t("refusedTitle", { channel })}>
          <p>{t("refused")}</p>
          {c.earlierError ? (
            <p className="mt-1 text-xs">
              {c.earlierError === "unreachable" ? (
                t("unreachable", { channel })
              ) : (
                <>
                  {t("said", { channel })} <bdi>{c.earlierError}</bdi>
                </>
              )}
            </p>
          ) : null}
          <div className="mt-2 flex flex-wrap items-center gap-3">
            {ask(t("again"))}
            {calendar}
          </div>
        </Alert>
      ) : c.earlierState === "by_hand" ? (
        <Alert tone="warning" title={t("byHandTitle", { channel })}>
          <p>{t("byHand")}</p>
          <p className="mt-2">{calendar}</p>
        </Alert>
      ) : (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-muted">
          <p>
            {c.earlierState === "waiting"
              ? t("waiting", { channel })
              : c.earlierState === "asked" && c.earlierAt
                ? t("asked", { channel, when: moment(c.earlierAt, locale, timeZone) })
                : t("never", { channel })}
          </p>
          {c.earlierState === "waiting" ? null : ask(t(c.earlierState ? "again" : "ask"))}
        </div>
      )}
    </div>
  );
  return (
    <>
      <AutoRefresh everyMs={4_000} active={c.earlierState === "waiting"} />
      {said}
    </>
  );
}
