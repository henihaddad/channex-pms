import { getLocale, getTranslations } from "next-intl/server";
import { CLOSING_DAYS } from "@pms/core";
import { Alert, Card, ConfirmSubmit, SubmitButton } from "@/components/ui";
import { longDay } from "@/lib/format";
import { keepAccountAction, leavePlatformAction } from "./billing.actions";

/** Closing the account, said with its consequences (spec 12 §12.3). */
export async function CloseAccount({ name }: { name: string }) {
  const t = await getTranslations("billing");
  return (
    <Card title={t("leave")}>
      <p className="max-w-prose text-sm text-muted">{t("leaveHint", { days: CLOSING_DAYS })}</p>
      <form action={leavePlatformAction} className="mt-3">
        <ConfirmSubmit
          size="md"
          title={t("leaveTitle", { name })}
          body={t("leaveBody", { days: CLOSING_DAYS })}
          confirmLabel={t("leaveConfirm")}
          cancelLabel={t("leaveCancel")}
          pendingLabel={t("leaving")}
          password
          testId="leave-platform"
        >
          {t("leaveConfirm")}
        </ConfirmSubmit>
      </form>
    </Card>
  );
}

/** What an account that is closing shows first: until when, and the way back. */
export async function ClosingNotice({ purgedOn }: { purgedOn: string }) {
  const [t, locale] = [await getTranslations("billing"), await getLocale()];
  return (
    <Alert tone="warning" live={false} title={t("closing.title")} data-testid="account-closing">
      <p>{t("closing.body", { date: longDay(purgedOn, locale) })}</p>
      <form action={keepAccountAction} className="mt-3">
        <SubmitButton testId="keep-account" pendingLabel={t("closing.keeping")}>
          {t("closing.keep")}
        </SubmitButton>
      </form>
    </Alert>
  );
}
