import { getLocale, getTranslations } from "next-intl/server";
import { CLOSING_DAYS } from "@pms/core";
import Link from "@/components/link";
import { SensitiveForm } from "@/components/password-again";
import { Alert, Card, ConfirmSubmit, SubmitButton } from "@/components/ui";
import { dayMonthYear } from "@/lib/format";
import { closeAccountAction, keepAccountAction } from "./billing.actions";

/** Closing the account, said with what follows from it (spec 12 §12.3). */
export async function CloseAccount({ name, paying }: { name: string; paying: boolean }) {
  const t = await getTranslations("billing");
  return (
    <Card title={t("leave")}>
      <div className="flex max-w-prose flex-col gap-2 text-sm text-muted">
        <p>
          {t("leaveHint", { days: CLOSING_DAYS })}
          {paying ? ` ${t("leaveFree")}` : null}
        </p>
        <p>
          <Link href="/channels" className="font-medium underline">
            {t("leaveMoving")}
          </Link>
        </p>
      </div>
      <SensitiveForm action={closeAccountAction} className="mt-3">
        <ConfirmSubmit
          size="md"
          title={t("leaveTitle", { name })}
          body={t("leaveBody", { days: CLOSING_DAYS })}
          confirmLabel={t("leaveConfirm")}
          cancelLabel={t("leaveCancel")}
          pendingLabel={t("leaving")}
          testId="close-account"
        >
          {t("leaveConfirm")}
        </ConfirmSubmit>
      </SensitiveForm>
    </Card>
  );
}

/** What an account that is closing shows first: until when, and the way back for whoever may take it. */
export async function ClosingNotice({ on, mayKeep }: { on: string; mayKeep: boolean }) {
  const [t, locale] = [await getTranslations("billing"), await getLocale()];
  return (
    <Alert tone="warning" live={false} title={t("closing.title")} data-testid="account-closing">
      <p>{t("closing.body", { date: dayMonthYear(on, locale) })}</p>
      {mayKeep ? (
        <form action={keepAccountAction} className="mt-3">
          <SubmitButton testId="keep-account" pendingLabel={t("closing.keeping")}>
            {t("closing.keep")}
          </SubmitButton>
        </form>
      ) : null}
    </Alert>
  );
}
