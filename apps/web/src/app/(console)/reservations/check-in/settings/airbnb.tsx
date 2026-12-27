"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { onChannel, type Authority, type CheckInSettings } from "@pms/core";
import { AUTHORITY_NAMES } from "@/components/check-in-text";
import { announce, Button, Card } from "@/components/ui";
import type { SetupListing } from "@/server/check-in-setup";

const RULES = "https://www.airbnb.com/help/article/4169";

/**
 * What Airbnb lets a host ask of its guests, and what that leaves of the settings (spec 10
 * §10.6a). Airbnb wants the listing to say what a law asks for before anybody books, so the
 * words for it are ready to be copied.
 */
export function OnAirbnb({
  listings,
  settings,
}: {
  listings: readonly SetupListing[];
  settings: CheckInSettings;
}) {
  const t = useTranslations("checkInSetup.airbnb");
  const comma = useTranslations("checkInSetup")("comma");
  const asks = (byLaw: boolean) =>
    onChannel(settings, { channel: "airbnb", nights: 3, byLaw }).leftOut;
  const authorities = [
    ...new Set(listings.flatMap((l) => (l.register && l.authority ? [l.authority] : []))),
  ];
  const others = listings.some((l) => !(l.register && l.authority));
  const list = (left: readonly string[]) => left.map((x) => t(`left.${x as "names"}`)).join(comma);
  const byLaw = asks(true);
  const free = asks(false);
  return (
    <Card
      id="airbnb"
      title={t("title")}
      className="flex scroll-mt-24 flex-col gap-4"
      data-testid="on-airbnb"
    >
      <p className="text-sm leading-relaxed text-muted">
        {t("text")}{" "}
        <a
          href={RULES}
          target="_blank"
          rel="noreferrer"
          className="font-semibold text-accent hover:underline"
        >
          {t("source")}
        </a>
      </p>
      <ul className="flex list-disc flex-col gap-1.5 ps-5 text-sm">
        {authorities.length > 0 ? (
          <li>
            {t("withLaw", { authorities: authorities.map((a) => AUTHORITY_NAMES[a]).join(comma) })}{" "}
            {byLaw.length > 0 ? t("leftOut", { what: list(byLaw) }) : null}
          </li>
        ) : null}
        {others ? (
          <li>
            {t(authorities.length > 0 ? "elsewhere" : "withoutLaw")}{" "}
            {free.length > 0 ? t("leftOut", { what: list(free) }) : null}
          </li>
        ) : null}
      </ul>
      {authorities.map((a) => (
        <Notice key={a} authority={a} />
      ))}
    </Card>
  );
}

function Notice({ authority }: { authority: Authority }) {
  const t = useTranslations("checkInSetup.airbnb");
  const [copied, setCopied] = useState(false);
  const text = t(`notice.${authority}`);
  return (
    <div className="flex flex-col gap-2 rounded-control bg-default p-4 text-sm">
      <p className="font-semibold">{t("noticeTitle")}</p>
      <p className="leading-relaxed" dir="auto">
        {text}
      </p>
      <Button
        size="sm"
        variant="secondary"
        className="self-start"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            setCopied(true);
            announce(t("copied"));
          } catch {
            setCopied(false);
          }
        }}
        data-testid={`copy-notice-${authority}`}
      >
        {t(copied ? "copied" : "copy")}
      </Button>
    </div>
  );
}
