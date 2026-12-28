import Link from "@/components/link";
import { getLocale, getTranslations } from "next-intl/server";
import { Chip, TBody, THead, Table, Td, Th, Tr } from "@/components/ui";
import { elapsed } from "@/lib/format";
import { placeName } from "@/lib/place";
import type { ChannelsOverview } from "./channels.actions";
import { channelOf } from "./channel-meta";

/** "Which room is which, per channel": each room type against each connected channel, Direct and the last push. */
export async function RoomsTable({ rooms }: { rooms: ChannelsOverview["rooms"] }) {
  const [t, locale] = await Promise.all([getTranslations("channels.board"), getLocale()]);
  const channels = [
    ...new Map(
      rooms
        .filter((r) => r.adapterCode)
        .map((r) => [channelOf(r.adapterCode!).name, channelOf(r.adapterCode!)]),
    ).values(),
  ];
  const byRoom = new Map<string, typeof rooms>();
  for (const r of rooms) byRoom.set(r.roomTypeId, [...(byRoom.get(r.roomTypeId) ?? []), r]);
  return (
    <Table cards="phone">
      <THead>
        <Tr className="hover:bg-transparent">
          <Th>{t("propertyRoom")}</Th>
          {channels.map((c) => (
            <Th key={c.name}>{c.name}</Th>
          ))}
          <Th>{t("direct")}</Th>
          <Th>{t("lastPush")}</Th>
        </Tr>
      </THead>
      <TBody>
        {[...byRoom.values()].map((rs) => {
          const r0 = rs[0]!;
          const missing = rs.some((r) => r.connectionId && r.otaRoomCodes.length === 0);
          return (
            <Tr key={r0.roomTypeId} className={missing ? "bg-warning-soft/40" : undefined}>
              <Td card="title">
                <Link
                  href={`/properties/${r0.propertyId}`}
                  className="font-semibold text-foreground hover:underline"
                >
                  <bdi>{placeName(r0.propertyTitle, r0.roomTitle)}</bdi>
                </Link>
              </Td>
              {channels.map((c) => {
                const cell = rs.find(
                  (r) => r.adapterCode && channelOf(r.adapterCode).name === c.name,
                );
                if (!cell)
                  return (
                    <Td key={c.name} card="hide" className="text-muted">
                      —
                    </Td>
                  );
                return (
                  <Td key={c.name} label={c.name}>
                    {cell.otaRoomCodes.length > 0 ? (
                      <Chip size="sm">
                        {cell.otaRoomCodes
                          .map((x) => (x.length > 12 ? `${x.slice(0, 12)}…` : x))
                          .join(", ")}
                      </Chip>
                    ) : (
                      <Link
                        href={`/channels/${cell.connectionId}`}
                        className="text-xs font-semibold text-warning-soft-foreground underline"
                      >
                        {t("notAssignedCell", { n: cell.waitingBookings })}
                      </Link>
                    )}
                  </Td>
                );
              })}
              <Td {...(r0.direct ? { label: t("direct") } : { card: "hide" as const })}>
                {r0.direct ? (
                  <Chip size="sm" color="success">
                    {t("live")}
                  </Chip>
                ) : (
                  <span className="text-muted">—</span>
                )}
              </Td>
              <Td
                className="text-muted"
                {...(r0.lastPushAt ? { label: t("lastPush") } : { card: "hide" as const })}
              >
                {r0.lastPushAt
                  ? t("ago", { ago: elapsed(r0.lastPushAt, new Date(), locale) })
                  : "—"}
              </Td>
            </Tr>
          );
        })}
      </TBody>
    </Table>
  );
}
