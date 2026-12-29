"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { usePasswordAgain } from "@/components/password-again";
import { Alert, ConfirmSubmit, KeptForm } from "@/components/ui";
import { eraseGuestAction } from "../../guests.actions";

/** The last step of erasing (GST-6): what cannot be taken back is asked once more, with the password. */
export function EraseForm({ id, name }: { id: string; name: string }) {
  const t = useTranslations("guests.erase");
  const [password, withPassword] = usePasswordAgain();
  const [needed, setNeeded] = useState(false);
  const [, start] = useTransition();
  const erase = () =>
    start(async () => {
      const answer = await withPassword(() => eraseGuestAction({ guestId: id }));
      start(() => setNeeded(answer.needed === true));
    });
  return (
    <>
      {password}
      <KeptForm action={erase} className="flex flex-col items-start gap-3">
        {needed ? <Alert>{t("neededNow")}</Alert> : null}
        <ConfirmSubmit
          size="md"
          title={t("sure", { name })}
          body={t("sureBody")}
          confirmLabel={t("go")}
          cancelLabel={t("keep")}
          pendingLabel={t("going")}
          testId="erase-for-good"
        >
          {t("go")}
        </ConfirmSubmit>
      </KeptForm>
    </>
  );
}
