"use client";

import { byText } from "@pms/core";
import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { saveNoticeChoicesAction } from "@/app/notices.actions";
import { Button, Card, Checkbox, cn, Select, Switch, useToast } from "@/components/ui";
import { ask } from "@/lib/ask";
import { elapsed } from "@/lib/format";
import type { NoticeChoices, NoticeDevice, TopicChoice } from "@/server/notices";
import { useNotices } from "./center";
import { hindered, useTest } from "./device-card";
import { browserZone } from "./this-device";
import { TOPIC_ICONS } from "./topic-icon";

type Chosen = Pick<NoticeChoices, "topics" | "everyMessage" | "discreet" | "quiet">;

const HOURS = Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, "0")}:00`);

/**
 * What reaches one person, where and when (spec 09 §9.11). Every switch saves itself: there is no
 * button to forget, and what was turned off is off when the phone is put away.
 */
export function NoticeSettings({ choices, nowIso }: { choices: NoticeChoices; nowIso: string }) {
  const t = useTranslations("noticeSettings");
  const [now, set] = useState<Chosen>({
    topics: choices.topics,
    everyMessage: choices.everyMessage,
    discreet: choices.discreet,
    quiet: choices.quiet,
  });
  const { topics, everyMessage, discreet, quiet } = now;
  const [zone, setZone] = useState(choices.zone);
  const [toast, show] = useToast();
  const [, start] = useTransition();
  const saved = useRef(now);

  const save = (change: Partial<Chosen>) => {
    const all = { ...now, ...change };
    set(all);
    // the hours are on the clock of whoever chooses them, here and now
    const here = browserZone();
    start(async () => {
      try {
        await saveNoticeChoicesAction({
          topics: Object.fromEntries(
            all.topics.map((x) => [x.topic, { push: x.push, mail: x.mail }]),
          ),
          ...(all.everyMessage === null ? {} : { everyMessage: all.everyMessage }),
          discreet: all.discreet,
          quiet: all.quiet,
          zone: here,
        });
        saved.current = all;
        setZone(here);
      } catch {
        set(saved.current);
        show({ text: t("notSaved"), error: true });
      }
    });
  };
  const choose = (topic: TopicChoice["topic"], way: Partial<Pick<TopicChoice, "push" | "mail">>) =>
    save({ topics: topics.map((x) => (x.topic === topic ? { ...x, ...way } : x)) });

  // nobody knows an address of theirs: there is nothing to choose about mails
  const ways = choices.email === null ? (["push"] as const) : (["push", "mail"] as const);
  // the page may have been given another language since it was opened, on this very page
  const names = new Map(choices.topics.map((x) => [x.topic, x.name]));
  // somebody who is only told of their own work reads about that
  const ownOnly = topics.every((x) => x.topic === "my_work");
  return (
    <div className="flex flex-col gap-5">
      <ThisDeviceCard />
      <OtherDevices first={choices.devices} nowIso={nowIso} />
      <Card
        title={t("what")}
        // their one line says it all
        {...(ownOnly ? {} : { description: t("whatLead") })}
        data-testid="notice-topics"
      >
        <div
          className={cn(
            "-mt-1 grid items-center gap-x-5 sm:gap-x-9",
            ways.length > 1
              ? "grid-cols-[minmax(0,1fr)_auto_auto]"
              : "grid-cols-[minmax(0,1fr)_auto]",
          )}
        >
          <span />
          {ways.map((way) => (
            <span key={way} className="pb-1 text-center text-xs font-semibold text-muted">
              {t(way)}
            </span>
          ))}
          {topics.map((x) => (
            <div
              key={x.topic}
              className="col-span-full grid grid-cols-subgrid items-center border-t border-border py-2.5"
              data-topic={x.topic}
            >
              <div className="flex min-w-0 items-start gap-3">
                <span aria-hidden="true" className="mt-0.5 hidden text-muted sm:block">
                  {TOPIC_ICONS[x.topic]}
                </span>
                <div className="min-w-0">
                  <p className="text-sm font-semibold">{names.get(x.topic)}</p>
                  <p className="text-[13px] text-muted">{t(`topics.${x.topic}`)}</p>
                  {x.topic === "messages" && everyMessage !== null && (x.push || x.mail) ? (
                    <Checkbox
                      className="mt-1.5"
                      checked={everyMessage}
                      onChange={(on) => save({ everyMessage: on })}
                      testId="every-message"
                    >
                      {t("everyMessage")}
                    </Checkbox>
                  ) : null}
                </div>
              </div>
              {ways.map((way) => (
                <Switch
                  key={way}
                  className="justify-center"
                  checked={x[way]}
                  onChange={(on) => choose(x.topic, { [way]: on })}
                  testId={`notice-${x.topic}-${way}`}
                >
                  <span className="sr-only">
                    {t(way === "push" ? "pushOf" : "mailOf", { topic: names.get(x.topic) ?? "" })}
                  </span>
                </Switch>
              ))}
            </div>
          ))}
        </div>
        {choices.email === null ? null : (
          <p className="text-[13px] text-muted">
            {t.rich("mailNote", { to: () => <bdi className="font-medium">{choices.email}</bdi> })}
          </p>
        )}
      </Card>
      {ownOnly ? null : (
        <Card data-testid="notice-names">
          <Switch
            checked={!discreet}
            onChange={(on) => save({ discreet: !on })}
            testId="names-shown"
            description={t("namesLead")}
          >
            <span className="text-base font-bold">{t("names")}</span>
          </Switch>
        </Card>
      )}
      <Card data-testid="notice-quiet">
        <Switch
          checked={quiet.on}
          onChange={(on) => save({ quiet: { ...quiet, on } })}
          testId="quiet-on"
          description={t("quietLead")}
        >
          <span className="text-base font-bold">{t("quiet")}</span>
        </Switch>
        {quiet.on ? (
          <>
            <div className="flex flex-wrap items-end gap-3">
              {(["from", "to"] as const).map((end) => (
                <Select
                  key={end}
                  label={t(end)}
                  className="w-28"
                  value={quiet[end]}
                  onChange={(v) => save({ quiet: { ...quiet, [end]: v } })}
                  options={[...new Set([...HOURS, quiet[end]])]
                    .sort(byText)
                    .map((h) => ({ value: h, label: h }))}
                  testId={`quiet-${end}`}
                />
              ))}
              <p className="pb-2.5 text-[13px] text-muted">
                {t.rich("zone", { zone: () => <bdi>{zone.replaceAll("_", " ")}</bdi> })}
              </p>
            </div>
            <p className="text-[13px] text-muted">{t(ownOnly ? "urgentOwn" : "urgent")}</p>
          </>
        ) : null}
      </Card>
      {toast}
    </div>
  );
}

/** Whether this browser shows them, and the one step that changes it. */
function ThisDeviceCard() {
  const t = useTranslations("noticeSettings");
  const tn = useTranslations("notices");
  const notices = useNotices();
  const test = useTest();
  const check = notices?.device.check;
  useEffect(() => {
    // switched off from another device a moment ago: this page says so, others within the day
    void check?.();
    // once, when the page opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!notices) return null;
  const { device } = notices;
  const why = hindered(device);
  const on = device.state === "on";
  const say: ReactNode =
    device.state === "checking"
      ? t("checking")
      : on
        ? test.outcome
          ? tn(`device.test.${test.outcome}`)
          : t("isOn")
        : why
          ? tn(`device.${why}`)
          : t("isOff");
  const send = (id: string | null) => {
    if (id) void test.send(id);
  };
  return (
    <Card data-testid="this-device" data-state={device.state}>
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 flex-1 basis-64">
          <h2 className="flex items-center gap-2 text-base font-bold">
            <span
              aria-hidden="true"
              className={`size-2.5 rounded-full ${on ? "bg-success" : "bg-border-control"}`}
            />
            {t("thisDevice")}
          </h2>
          <p className="mt-0.5 text-sm text-muted" role="status">
            {say}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {on ? (
            <>
              <Button
                size="sm"
                variant="secondary"
                disabled={test.testing}
                onClick={() => send(device.id())}
                data-testid="device-test"
              >
                {test.testing ? t("testing") : t("test")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={device.busy}
                onClick={() => void device.off()}
                data-testid="device-turn-off"
              >
                {t("turnOff")}
              </Button>
            </>
          ) : device.state === "off" ? (
            <Button
              variant="primary"
              disabled={device.busy}
              onClick={() => void device.on().then(send)}
              data-testid="device-turn-on"
            >
              {device.busy ? tn("device.turningOn") : tn("device.turnOn")}
            </Button>
          ) : null}
        </div>
      </div>
    </Card>
  );
}

/** A phone that was lost or sold is taken off from here. */
function OtherDevices({ first, nowIso }: { first: NoticeDevice[]; nowIso: string }) {
  const t = useTranslations("noticeSettings");
  const locale = useLocale();
  const notices = useNotices();
  const [devices, setDevices] = useState(first);
  const [failed, setFailed] = useState(false);
  const here = notices?.device;
  // which of them this browser is, only the browser can say when its person came by a link
  if (here?.state === "checking" && !devices.some((d) => d.here)) return null;
  const others = devices.filter((d) => !((d.here || d.id === here?.id()) && here?.state !== "off"));
  if (others.length === 0) return null;
  return (
    <Card title={t("others")} data-testid="other-devices">
      <ul className="-my-2 flex flex-col divide-y divide-border">
        {others.map((d) => (
          <li key={d.id} className="flex items-center justify-between gap-4 py-2.5 text-sm">
            <div className="min-w-0">
              <p className="truncate font-semibold">
                <bdi>{d.name}</bdi>
              </p>
              <p className="text-[13px] text-muted">
                {d.lastUsedAt
                  ? t("lastUsed", { ago: elapsed(d.lastUsedAt, new Date(nowIso), locale) })
                  : t("neverUsed")}
              </p>
            </div>
            <Button
              size="sm"
              variant="ghost"
              aria-label={t("removeOne", { name: d.name })}
              onClick={() => {
                setFailed(false);
                setDevices((was) => was.filter((x) => x.id !== d.id));
                ask(`/api/v1/notices/devices/${d.id}`, { method: "DELETE" }).catch(() => {
                  setDevices(first);
                  setFailed(true);
                });
              }}
            >
              {t("remove")}
            </Button>
          </li>
        ))}
      </ul>
      {failed ? (
        <p role="alert" className="text-sm text-danger">
          {t("notRemoved")}
        </p>
      ) : null}
    </Card>
  );
}
