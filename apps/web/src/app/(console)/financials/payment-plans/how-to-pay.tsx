"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { usePasswordAgain } from "@/components/password-again";
import { Button, Textarea, useToast } from "@/components/ui";
import { setHowToPayAction } from "./plans.actions";

/**
 * The host's own words on how to pay them; guests read them exactly as written. Whoever changes
 * them changes where money goes, so the password is asked again.
 */
export function HowToPayForm({ text }: { text: string }) {
  const t = useTranslations("paymentPlans");
  const [words, setWords] = useState(text);
  const [pending, start] = useTransition();
  const [password, withPassword] = usePasswordAgain();
  const [toast, say] = useToast();
  const save = () =>
    start(async () => {
      const r = await withPassword(() => setHowToPayAction(words)).catch(() => null);
      if (!r) say({ text: t("failed"), error: true });
      else if (!r.password) say({ text: t("settings.saved") });
    });
  return (
    <>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
        className="flex flex-col items-start gap-3"
      >
        <Textarea
          aria-label={t("settings.howToPay")}
          value={words}
          onChange={(e) => setWords(e.target.value)}
          placeholder={t("settings.howToPayPlaceholder")}
          maxLength={2000}
          rows={5}
          dir="auto"
          data-testid="how-to-pay-text"
        />
        <Button
          type="submit"
          variant="secondary"
          disabled={pending || words.trim() === text.trim()}
          aria-busy={pending || undefined}
          data-testid="save-how-to-pay"
        >
          {pending ? t("editor.saving") : t("settings.save")}
        </Button>
      </form>
      {password}
      {toast}
    </>
  );
}
