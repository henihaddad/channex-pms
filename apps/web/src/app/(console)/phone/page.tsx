import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import type { RingLogRow } from "@pms/db";
import { Dots } from "@/components/dots";
import Link from "@/components/link";
import { QrCode } from "@/components/qr-code";
import { Card, Chip, PageHeader, SubmitButton } from "@/components/ui";
import { clockPlace } from "@/lib/clock-place";
import { dayClock, elapsed } from "@/lib/format";
import { guard } from "@/server/guard";
import type { PhonePage as Phone } from "@/server/phone";
import { forgetPhoneAction, loadPhone } from "./phone.actions";
import { PhoneForm } from "./phone-form";
import { TestPhone, ThisDevice } from "./this-device";

export async function generateMetadata() {
  const t = await getTranslations("phone");
  return { title: t("title") };
}

/**
 * OTAbridge on the phone (spec 09 §9.13; personas: the owner-operator, the property manager, guest
 * relations and the operations coordinator): switched on here, what it rings for, and what it was
 * asked about lately, with the reason for everything that stayed silent.
 */
export default async function PhonePage() {
  const [page, t, locale, messages] = await Promise.all([
    guard(() => loadPhone()),
    getTranslations("phone"),
    getLocale(),
    getMessages(),
  ]);
  const { setting, devices } = page;
  const zones = [...new Set([setting.timezone, page.homeZone])];
  return (
    <NextIntlClientProvider locale={locale} messages={{ phone: messages.phone }}>
      <div className="flex flex-col gap-5" data-testid="phone-page">
        <PageHeader title={t("title")} description={t("lead")} />
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-2">
          <div className="flex flex-col gap-5">
            <Card title={t("here.title")}>
              <ThisDevice
                who={page.who}
                publicKey={page.publicKey}
                known={devices.some((d) => d.here)}
              />
            </Card>
            <Scan url={page.url} />
            {devices.length > 0 ? <Devices devices={devices} /> : null}
          </div>
          <div className="flex flex-col gap-5">
            <Card title={t("what.title")}>
              <PhoneForm
                setting={setting}
                zones={zones.map((zone) => ({ zone, place: clockPlace(zone, locale) }))}
                chosen={devices.length > 0}
              />
            </Card>
            <Lately log={page.log} timezone={setting.timezone} />
          </div>
        </div>
      </div>
    </NextIntlClientProvider>
  );
}

/** Beside a computer: the way onto the phone. On the phone itself it is not needed. */
async function Scan({ url }: { url: string }) {
  const t = await getTranslations("phone.scan");
  return (
    <Card title={t("title")} className="max-lg:hidden">
      <div className="flex items-center gap-5">
        <QrCode
          text={url}
          label={t("code")}
          className="h-36 w-36 shrink-0 rounded-control border border-border"
        />
        <div className="min-w-0">
          <ol className="flex list-decimal flex-col gap-1.5 ps-4 text-sm leading-relaxed">
            <li>{t("step1")}</li>
            <li>{t("step2")}</li>
            <li>{t("step3")}</li>
          </ol>
          <p className="mt-3 truncate text-sm text-muted" dir="ltr">
            {url.replace(/^https?:\/\//, "")}
          </p>
        </div>
      </div>
    </Card>
  );
}

async function Devices({ devices }: { devices: Phone["devices"] }) {
  const [t, locale] = await Promise.all([getTranslations("phone.devices"), getLocale()]);
  return (
    <Card title={t("title")}>
      <ul className="-my-3 divide-y divide-border">
        {devices.map((d) => (
          <li
            key={d.id}
            className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3"
            data-testid="phone-device"
            data-here={d.here}
          >
            <div className="min-w-0">
              <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                <bdi>{d.label}</bdi>
                {d.here ? (
                  <Chip size="sm" color="accent">
                    {t("here")}
                  </Chip>
                ) : null}
              </p>
              <p className="text-sm text-muted">
                {d.lastOkAt
                  ? t("rang", { ago: elapsed(d.lastOkAt, new Date(), locale) })
                  : t("notYet")}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <TestPhone id={d.id} />
              <form action={forgetPhoneAction}>
                <input type="hidden" name="device" value={d.id} />
                <SubmitButton size="sm" variant="tertiary" testId="phone-forget">
                  {t("remove")}
                </SubmitButton>
              </form>
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** What the phones were asked about, newest first: a phone that stays silent says why (RING-8). */
async function Lately({ log, timezone }: { log: RingLogRow[]; timezone: string }) {
  const [t, locale] = await Promise.all([getTranslations("phone.lately"), getLocale()]);
  const at = (iso: string) => dayClock(iso, timezone, locale);
  const said = (r: RingLogRow): string => {
    if (r.state === "rung") return t("rung", { time: at(r.settledAt ?? r.dueAt) });
    if (r.state === "dropped") return t(`silent.${r.why ?? "gone"}`);
    if (r.why === "quiet") return t("held", { time: at(r.dueAt) });
    return t(r.why === "autopilot" ? "autopilotFirst" : "soon");
  };
  return (
    <Card title={t("title")} description={t("line")}>
      {log.length === 0 ? (
        <p className="text-sm text-muted">{t("none")}</p>
      ) : (
        <ul className="-my-2.5 divide-y divide-border" data-testid="phone-log">
          {log.map((r) => (
            <li
              key={r.id}
              className="flex items-start gap-3 py-2.5 text-sm"
              data-testid="phone-log-row"
              data-kind={r.kind}
              data-state={r.state}
              data-why={r.why ?? undefined}
            >
              <span
                aria-hidden="true"
                className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${r.state === "rung" ? "bg-success" : r.state === "waiting" ? "bg-warning" : "bg-border-control"}`}
              />
              <span className="min-w-0 flex-1">
                <Link href={r.path} className="font-medium hover:underline">
                  <Dots parts={[t(`kinds.${r.kind}`), r.home]} />
                </Link>
                <span className="block text-muted">{said(r)}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
