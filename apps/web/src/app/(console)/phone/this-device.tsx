"use client";

import { useState, useSyncExternalStore, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { PhoneSwitch } from "@/components/phone-switch";
import { announce, Button } from "@/components/ui";
import { installOffer, onInstallOffer, setInstallOffer } from "@/lib/phone-browser";
import { keepPhoneAction, switchOffAction, switchOnAction, tryPhoneAction } from "./phone.actions";

/** The switch for the browser this page is open in, and the app itself where a browser offers it. */
export function ThisDevice({
  who,
  publicKey,
  known,
}: {
  who: string;
  publicKey: string;
  known: boolean;
}) {
  const t = useTranslations("phone.here");
  const offer = useSyncExternalStore(onInstallOffer, installOffer, () => null);
  const router = useRouter();
  return (
    <PhoneSwitch
      who={who}
      publicKey={publicKey}
      known={known}
      words={{
        off: t("off"),
        offLine: t("offLine"),
        start: t("start"),
        on: t("on"),
        onLine: t("onLine"),
        stop: t("stop"),
        blocked: t("blocked"),
        blockedLine: t("blockedLine"),
        none: t("none"),
        noneLine: t("noneLine"),
        install: t("install"),
        steps: [t("step1"), t("step2"), t("step3")],
        problems: {
          asked: t("asked"),
          unreachable: t("unreachable"),
          silent: t("silent"),
          failed: t("failed"),
        },
      }}
      register={switchOnAction}
      // on as far as this browser knows, and not on the list: somebody took it off elsewhere, or
      // signed in here a moment ago
      keep={
        known
          ? undefined
          : async (subscription) => {
              const wanted = await keepPhoneAction(subscription);
              if (wanted) router.refresh();
              return wanted;
            }
      }
      stop={switchOffAction}
    >
      {offer ? (
        <Button
          variant="outline"
          onClick={() => {
            void offer.prompt().finally(() => setInstallOffer(null));
          }}
          data-testid="install-app"
        >
          {t("installApp")}
        </Button>
      ) : null}
    </PhoneSwitch>
  );
}

/** One message to one device, to hear that it works, with the answer of its push service. */
export function TestPhone({ id }: { id: string }) {
  const t = useTranslations("phone.devices");
  const [said, setSaid] = useState<string | null>(null);
  const [asking, start] = useTransition();
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        disabled={asking}
        aria-busy={asking || undefined}
        data-testid="phone-test"
        onClick={() => {
          start(async () => {
            const outcome = await tryPhoneAction(id).catch(() => "later" as const);
            const words = t(
              outcome === "sent" ? "sent" : outcome === "gone" || !outcome ? "gone" : "later",
            );
            setSaid(words);
            announce(words);
          });
        }}
      >
        {t("test")}
      </Button>
      {said ? (
        <span className="order-last basis-full text-sm text-muted" data-testid="phone-test-said">
          {said}
        </span>
      ) : null}
    </>
  );
}
