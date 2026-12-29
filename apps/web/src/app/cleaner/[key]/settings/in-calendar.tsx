import { getTranslations } from "next-intl/server";
import { CopyButton } from "@/components/copy-button";
import { AnchorButton, Card } from "@/components/ui";

/** Their cleans in the calendar of the phone, beside everything else they have to do (CLN-6). */
export async function InCalendar({ address }: { address: string }) {
  const t = await getTranslations("cleaner.calendar");
  return (
    <Card title={t("title")} description={t("lead")}>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap gap-2">
          {/* a phone hands this scheme to its calendar, which then asks for the address by itself */}
          <AnchorButton
            variant="primary"
            href={address.replace(/^https?:/, "webcal:")}
            data-testid="calendar-open"
          >
            {t("open")}
          </AnchorButton>
          <CopyButton
            value={address}
            label={t("copy")}
            copied={t("copied")}
            testId="calendar-copy"
          />
        </div>
        <p className="text-xs text-muted">{t("google")}</p>
      </div>
    </Card>
  );
}
