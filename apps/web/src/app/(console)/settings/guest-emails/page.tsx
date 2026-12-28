import { getLocale, getTranslations } from "next-intl/server";
import { GUEST_LANGUAGES, guestLanguage } from "@pms/core";
import { ClientMessages } from "@/components/client-messages";
import { GuestEmailStudio } from "@/components/guest-emails/studio";
import { Alert, Description, SectionTitle } from "@/components/ui";
import { guard } from "@/server/guard";
import { loadGuestEmails } from "./guest-emails.actions";

export async function generateMetadata() {
  const t = await getTranslations("guestEmails");
  return { title: t("title") };
}

/** A language named in itself, first letter up ("français" → "Français"). */
const nativeName = (code: string): string => {
  const name = new Intl.DisplayNames([code], { type: "language" }).of(code) ?? code;
  return name.charAt(0).toLocaleUpperCase(code) + name.slice(1);
};

/**
 * Settings → Guest emails (spec 09 §9.5a). Persona: the `org_owner` or `org_admin` who sells
 * directly and wants to see what goes out in their name before a guest does.
 */
export default async function GuestEmailsPage() {
  const t = await getTranslations("guestEmails");
  const page = await guard(() => loadGuestEmails());
  return (
    <ClientMessages namespaces={["guestEmails"]}>
      <div className="flex flex-col gap-6">
        <div className="flex flex-col gap-1.5">
          <SectionTitle>{t("title")}</SectionTitle>
          <Description className="max-w-prose text-sm">{t("lead")}</Description>
        </div>
        {page.sends ? null : (
          <Alert tone="warning" title={t("off.title")} data-testid="mail-off">
            <p>{t("off.body")}</p>
            <pre
              dir="ltr"
              className="scrollbar mt-2 overflow-x-auto rounded-xl bg-surface p-3 text-start font-mono text-xs leading-relaxed text-foreground"
            >
              {`MAIL_TRANSPORT=smtp\nSMTP_URL=smtps://user:password@mail.example.com\nMAIL_FROM="${page.places[0]?.brand.replace(/"/g, "") ?? "Your name"} <hello@example.com>"`}
            </pre>
          </Alert>
        )}
        <GuestEmailStudio
          page={page}
          languages={GUEST_LANGUAGES.map((code) => ({ code, name: nativeName(code) }))}
          language={guestLanguage(await getLocale())}
        />
      </div>
    </ClientMessages>
  );
}
