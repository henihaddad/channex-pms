"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import type { PushOutcome } from "@pms/core";
import { testDeviceAction } from "@/app/notices.actions";
import { Button, cn } from "@/components/ui";
import { navIcons } from "@/app/(console)/nav-icons";
import { useRemembered } from "@/lib/use-remembered";
import { useNotices, type ThisDevice } from "./center";

/** What a test did, and what to look at when nothing appears: the last step is the device's own. */
export function useTest(): {
  outcome: PushOutcome | "failed" | null;
  testing: boolean;
  send: (id: string) => Promise<PushOutcome | "failed">;
} {
  const [outcome, setOutcome] = useState<PushOutcome | "failed" | null>(null);
  const [testing, setTesting] = useState(false);
  return {
    outcome,
    testing,
    send: async (id) => {
      setTesting(true);
      const got = await testDeviceAction(id).catch(() => "failed" as const);
      setOutcome(got);
      setTesting(false);
      return got;
    },
  };
}

/** Why it cannot be switched on here, and what would change that. Null: it can. */
export function hindered(
  device: ThisDevice,
): "failed" | "install" | "blocked" | "insecure" | "unsupported" | null {
  if (device.failed) return "failed";
  switch (device.state) {
    case "install":
    case "blocked":
    case "insecure":
    case "unsupported":
      return device.state;
    default:
      return null;
  }
}

/**
 * The offer to show notifications on this very device, where people already look: in the bell's
 * list and on the phone page. Gone once it is on, or somebody said "not now".
 */
export function DeviceOffer({ own, className }: { own: boolean; className?: string }) {
  const t = useTranslations("notices");
  const notices = useNotices();
  const [later, setLater] = useRemembered("pms.push.later", false);
  const test = useTest();
  // stays for the sentence about the test it has just sent
  const [justOn, setJustOn] = useState(false);
  if (!notices) return null;
  const { device } = notices;
  const why = hindered(device);
  if (!justOn && (later || !(device.state === "off" || why === "install" || why === "failed")))
    return null;

  const box = cn("rounded-xl bg-accent-soft p-3 text-sm text-accent-soft-foreground", className);
  if (justOn && device.state === "on")
    return (
      <div className={box} role="status" data-testid="device-on">
        <p className="font-semibold">{t("device.isOn")}</p>
        <p className="mt-0.5 text-[13px]">{t(`device.test.${test.outcome ?? "sent"}`)}</p>
      </div>
    );
  return (
    <div className={box} data-testid="device-offer" data-state={device.state}>
      <p className="font-semibold">{t("device.offer")}</p>
      <p className="mt-0.5 text-[13px]">
        {t(why ? `device.${why}` : own ? "device.aboutOwn" : "device.aboutOffice")}
      </p>
      <div className={cn("mt-2.5 flex flex-wrap gap-2", why === "install" && "-mb-1.5 -ms-3 mt-1")}>
        {why === "install" ? null : (
          <Button
            size="sm"
            variant="primary"
            disabled={device.busy}
            data-testid="device-turn-on"
            onClick={() =>
              void device.on().then((id) => {
                if (!id) return;
                setJustOn(true);
                void test.send(id);
              })
            }
          >
            <span className="inline-flex items-center gap-1.5">
              {navIcons.bell}
              {device.busy ? t("device.turningOn") : t("device.turnOn")}
            </span>
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={() => setLater(true)}>
          {t("device.later")}
        </Button>
      </div>
    </div>
  );
}
