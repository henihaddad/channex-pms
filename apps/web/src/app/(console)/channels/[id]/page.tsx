import { cache } from "react";
import { getLocale, getTranslations } from "next-intl/server";
import { ClientMessages } from "@/components/client-messages";
import { Card, Chip, PageHeader } from "@/components/ui";
import { guard } from "@/server/guard";
import { day } from "@/lib/format";
import { listPropertiesBrief, loadConnection } from "../channels.actions";
import { channelOf } from "../channel-meta";
import { EventLine } from "../event-line";
import { issueTexts } from "../words";
import { ConnectionMapping } from "./connection-mapping";
import { ActivateButton } from "./activate-button";
import { EarlierStays } from "./earlier-stays";
import { AirbnbImport } from "../airbnb-import";

/** One load per request, shared by the title and the page. */
const load = cache((id: string) => guard(() => loadConnection(id)));

const STATES = ["draft", "testing", "mapped", "active", "paused", "error", "removed"];

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const v = await load(id);
  return {
    title: `${v.connection.propertyTitle} · ${channelOf(v.connection.adapterCode).name}`,
  };
}

export default async function ConnectionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const v = await load(id);
  const [t, td, tm, tw, locale] = await Promise.all([
    getTranslations("channels"),
    getTranslations("channels.detail"),
    getTranslations("channels.mapping"),
    getTranslations("channels.wizard"),
    getLocale(),
  ]);
  const c = v.connection;
  const channel = channelOf(c.adapterCode).name;
  const state = STATES.includes(c.state) ? c.state : "draft";
  const settings = Object.entries(c.settings);
  const title = `${c.propertyTitle} · ${channel}`;
  // how it stands with them is said above, with what to do about it
  const events = v.events.filter((e) => !e.type.startsWith("reservations_"));
  return (
    <div className="space-y-6">
      <PageHeader
        title={title}
        crumb={[{ href: "/channels", label: t("title") }, { label: title }]}
      />
      <Card>
        <p
          className="flex flex-wrap items-center gap-2 text-sm text-muted"
          data-testid="connection-state"
          data-state={c.state}
        >
          <Chip
            size="sm"
            color={
              c.state === "active"
                ? "success"
                : c.state === "error"
                  ? "danger"
                  : c.state === "paused"
                    ? "warning"
                    : "default"
            }
          >
            {t(`states.${state}`)}
          </Chip>
          {c.readiness.ready
            ? td(c.state === "active" ? "live" : "ready", { channel })
            : td(c.state === "active" ? "liveNotReady" : "notReady", {
                channel,
                issues: issueTexts(c.readiness.issues, t),
              })}
        </p>
        {c.expectedRemovalDate ? (
          <p className="mt-2 text-sm text-danger" data-testid="removal-scheduled">
            {t("removalScheduled", { date: day(c.expectedRemovalDate, locale) })}
          </p>
        ) : null}
        {c.isActive ? (
          <EarlierStays
            connection={c}
            timeZone={v.timezone}
            channel={channel}
            mayAsk={v.mayActivate}
          />
        ) : null}
        <details className="mt-3 text-xs text-muted">
          <summary className="cursor-pointer font-medium">{td("technical")}</summary>
          <dl className="mt-2 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1">
            <dt>{td("channexChannel")}</dt>
            <dd className="font-mono">{c.channexChannelId ?? "—"}</dd>
            <dt>{td("settings")}</dt>
            <dd className="font-mono break-all">
              {settings.map(([k, val]) => `${k}=${val}`).join(", ") || "—"}
            </dd>
          </dl>
          <p className="mt-1">{td("secretsHidden")}</p>
        </details>
      </Card>
      {c.adapterCode === "AirBNB" && c.settings.managedIn === "channex" ? (
        <Card title={t("importTitle")}>
          <AirbnbImport
            connectionId={c.id}
            properties={await listPropertiesBrief()}
            labels={{
              load: t("importLoad"),
              hint: t("importHint"),
              none: t("importNone"),
              newProperty: t("importNew"),
              target: t("importTarget"),
              run: t.raw("importRun") as string,
              done: t.raw("importDone") as string,
              failed: tw("failed"),
            }}
          />
        </Card>
      ) : null}
      <Card title={tm("title", { channel })}>
        <ClientMessages namespaces={["channels.mapping"]}>
          <ConnectionMapping view={v} channel={channel} />
        </ClientMessages>
      </Card>
      {c.state !== "active" && c.state !== "removed" && v.mayActivate ? (
        <Card title={td("activateTitle")}>
          <p className="mb-3 text-sm text-muted">{td("activateBody", { channel })}</p>
          <ActivateButton
            connectionId={c.id}
            channel={channel}
            labels={{
              label: td("activateButton"),
              pending: tw("activating"),
              live: tw.raw("live") as string,
              notReadyNoReason: tw.raw("notReadyNoReason") as string,
              failed: tw("failed"),
            }}
          />
        </Card>
      ) : null}
      {events.length > 0 ? (
        <Card title={t("events")}>
          <ul className="text-sm">
            {events.map((e) => (
              <li key={e.id} className="border-t border-border py-2 first:border-t-0">
                <EventLine event={e} />
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </div>
  );
}
