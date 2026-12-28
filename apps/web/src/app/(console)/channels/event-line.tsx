import { getLocale, getTranslations } from "next-intl/server";
import { Chip } from "@/components/ui";
import { elapsed } from "@/lib/format";
import { eventText, type ChannelEventWords } from "./words";

/** Something a channel told us: how bad it is, what it means and what to do, and how long ago. */
export async function EventLine({
  event,
}: {
  event: ChannelEventWords & { severity: string; occurredAt: string };
}) {
  const [t, locale] = await Promise.all([getTranslations("channels"), getLocale()]);
  const { text, said } = eventText(event, t, locale);
  const [color, word] =
    event.severity === "p1"
      ? (["danger", "attention"] as const)
      : event.severity === "p2"
        ? (["warning", "sevWarning"] as const)
        : (["default", "sevInfo"] as const);
  const ago = elapsed(event.occurredAt, new Date(), locale);
  return (
    <div className="flex min-w-0 flex-col gap-1" data-testid="channel-event" data-type={event.type}>
      <p>
        <Chip size="sm" color={color} className="me-2">
          {t(`board.${word}`)}
        </Chip>
        {text}
      </p>
      <p className="text-xs text-muted">
        {t("board.ago", { ago })}
        {said ? (
          <>
            {" · "}
            {t("eventSaid")} <bdi>{said}</bdi>
          </>
        ) : null}
      </p>
    </div>
  );
}
