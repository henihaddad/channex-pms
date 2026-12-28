import { getLocale, getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import {
  Card,
  Chip,
  EmptyState,
  Facts,
  SectionTitle,
  SubmitButton,
  Table,
  TBody,
  Td,
  Th,
  THead,
  Tr,
} from "@/components/ui";
import { clock, colon } from "@/lib/format";
import { guard } from "@/server/guard";
import { InstallForm } from "./install-form";
import { loadPlugins, retryDeliveriesAction, setPluginEnabledAction } from "./plugins.actions";

export async function generateMetadata() {
  const t = await getTranslations("plugins");
  return { title: t("title") };
}

/** Names from the manifest, as its author wrote them; one line each when they do not fit. */
const codes = (words: readonly string[]): ReactNode =>
  words.length === 0 ? (
    "—"
  ) : (
    <span className="flex flex-wrap gap-x-3 gap-y-0.5" dir="ltr">
      {words.map((w) => (
        <code key={w} className="text-[13px]">
          {w}
        </code>
      ))}
    </span>
  );

/** Plugins (spec 12 §12.7, ADR-0004): install with an explicit permission grant, enable, retry, watch deliveries. */
export default async function PluginsPage() {
  const [t, locale] = await Promise.all([getTranslations("plugins"), getLocale()]);
  const { plugins, deliveries, zone } = await guard(() => loadPlugins());
  const named = new Map(plugins.map((p) => [p.manifest.key, p.manifest.name]));
  const open = new Set(deliveries.filter((d) => d.state !== "delivered").map((d) => d.pluginKey));
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1.5">
        <SectionTitle>{t("title")}</SectionTitle>
        <p className="max-w-[640px] text-sm text-muted">{t("hint")}</p>
      </div>
      {plugins.length === 0 ? (
        <EmptyState title={t("none")} description={t("reference")} />
      ) : (
        <Card title={t("installed")}>
          <ul className="divide-y divide-border" data-testid="plugin-list">
            {plugins.map((p) => (
              <li
                key={p.id}
                className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0"
                data-testid="plugin-row"
                data-enabled={p.enabled ? "1" : "0"}
              >
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  <h3 className="font-sans text-sm font-semibold wrap-anywhere">
                    <bdi>{p.manifest.name}</bdi>{" "}
                    <span className="font-normal text-muted">{p.manifest.version}</span>
                  </h3>
                  <Chip size="sm" color={p.enabled ? "success" : "default"}>
                    {t(p.enabled ? "enabled" : "disabled")}
                  </Chip>
                  <div className="ms-auto flex flex-wrap gap-2">
                    {open.has(p.manifest.key) ? (
                      <form action={retryDeliveriesAction}>
                        <input type="hidden" name="pluginId" value={p.id} />
                        <SubmitButton variant="ghost" size="sm">
                          {t("retry")}
                        </SubmitButton>
                      </form>
                    ) : null}
                    <form action={setPluginEnabledAction}>
                      <input type="hidden" name="pluginId" value={p.id} />
                      <input type="hidden" name="enabled" value={p.enabled ? "0" : "1"} />
                      <SubmitButton variant="secondary" testId="toggle-plugin" size="sm">
                        {p.enabled ? t("disable") : t("enable")}
                      </SubmitButton>
                    </form>
                  </div>
                </div>
                {p.breakerOpenUntil ? (
                  <p className="text-sm text-warning">
                    {t("breaker", { time: clock(p.breakerOpenUntil, zone, locale) })}
                  </p>
                ) : null}
                <Facts
                  items={[
                    [t("events"), codes(p.manifest.events)],
                    [t("permissions"), codes(p.manifest.permissions)],
                    [t("extensionPoints"), codes(p.manifest.extensionPoints)],
                    [t("address"), <bdi key="url">{p.endpointUrl}</bdi>],
                  ]}
                />
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Card title={t("install")}>
        <InstallForm
          labels={{
            endpoint: t("endpoint"),
            manifest: t("manifest"),
            manifestHint: t("manifestHint"),
            install: t("installButton"),
            // the secret goes in once the server has made it
            secret: t.raw("secret") as string,
          }}
        />
        {plugins.length > 0 ? <p className="mt-4 text-sm text-muted">{t("reference")}</p> : null}
      </Card>
      {deliveries.length > 0 ? (
        <Card title={t("deliveries")}>
          <Table data-testid="deliveries" cards="phone">
            <THead>
              <Tr>
                <Th>{t("plugin")}</Th>
                <Th>{t("event")}</Th>
                <Th>{t("state")}</Th>
                <Th className="text-end">{t("attempts")}</Th>
              </Tr>
            </THead>
            <TBody>
              {deliveries.map((d) => (
                <Tr key={d.id} data-testid="delivery-row" data-state={d.state}>
                  <Td card="title">
                    <bdi>{named.get(d.pluginKey) ?? d.pluginKey}</bdi>
                  </Td>
                  <Td card="meta">
                    <code className="text-[13px]" dir="ltr">
                      {d.eventType}
                    </code>
                  </Td>
                  <Td label={t("state")}>
                    {t.has(`deliveryState.${d.state}`) ? t(`deliveryState.${d.state}`) : d.state}
                    {d.lastError && d.state !== "delivered" ? (
                      <>
                        {colon(locale)}
                        <span dir="ltr">{d.lastError}</span>
                      </>
                    ) : null}
                  </Td>
                  <Td className="text-end" label={t("attempts")}>
                    {d.attempts}
                  </Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        </Card>
      ) : null}
    </div>
  );
}
