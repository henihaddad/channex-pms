"use client";

import { useActionState, useState } from "react";
import { useTranslations } from "next-intl";
import type { CleanerLanguage } from "@pms/core";
import Link from "@/components/link";
import {
  Description,
  FieldError,
  FormStack,
  Input,
  Label,
  Select,
  SubmitButton,
} from "@/components/ui";
import { submitKept } from "@/lib/submit-kept";
import { saveCleanerAction } from "./cleaners.actions";

export interface CleanerDraft {
  id: string | null;
  name: string;
  phone: string;
  email: string;
  language: CleanerLanguage;
}
export interface HomeChoice {
  id: string;
  title: string;
  mine: boolean;
  /** Somebody else has it as a rule today. */
  whose: string | null;
}

/** Who they are, how to reach them, and which homes are theirs from now on. */
export function CleanerForm({
  cleaner,
  homes,
  languages,
}: {
  cleaner: CleanerDraft;
  homes: HomeChoice[];
  languages: Array<{ value: string; label: string }>;
}) {
  const t = useTranslations("cleaners.form");
  const [refused, action, saving] = useActionState(saveCleanerAction, null);
  // held here, so that a number that was refused leaves everything else as it was typed
  const [d, setD] = useState(cleaner);
  const [mine, setMine] = useState(() => homes.filter((h) => h.mine).map((h) => h.id));
  const [mail, setMail] = useState(cleaner.id === null);
  const set = (patch: Partial<CleanerDraft>) => setD((x) => ({ ...x, ...patch }));
  return (
    <form action={action} onSubmit={submitKept(action)} data-testid="cleaner-form">
      <input type="hidden" name="cleanerId" value={d.id ?? ""} />
      <FormStack>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="cleaner-name">{t("name")}</Label>
            <Input
              id="cleaner-name"
              name="name"
              value={d.name}
              onChange={(e) => set({ name: e.target.value })}
              maxLength={80}
              required
              autoComplete="off"
              dir="auto"
            />
          </div>
          <Select
            id="cleaner-language"
            name="language"
            label={t("language")}
            value={d.language}
            onChange={(v) => set({ language: v as CleanerLanguage })}
            options={languages}
            testId="cleaner-language"
          />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="cleaner-phone">{t("phone")}</Label>
            <Input
              id="cleaner-phone"
              name="phone"
              type="tel"
              inputMode="tel"
              value={d.phone}
              onChange={(e) => set({ phone: e.target.value })}
              placeholder="+351 912 345 678"
              autoComplete="off"
              dir="ltr"
              className="text-start"
              aria-invalid={refused?.problem === "phone" || undefined}
              aria-describedby={
                refused?.problem === "phone" ? "cleaner-phone-error" : "cleaner-phone-hint"
              }
            />
            {refused?.problem === "phone" ? (
              <FieldError id="cleaner-phone-error">{t("phoneWrong")}</FieldError>
            ) : (
              <Description id="cleaner-phone-hint">{t("phoneHint")}</Description>
            )}
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="cleaner-email">{t("email")}</Label>
            <Input
              id="cleaner-email"
              name="email"
              type="email"
              value={d.email}
              onChange={(e) => set({ email: e.target.value })}
              autoComplete="off"
              spellCheck={false}
              dir="ltr"
              className="text-start"
              aria-invalid={refused?.problem === "email" || undefined}
              aria-describedby={
                refused?.problem === "email" ? "cleaner-email-error" : "cleaner-email-hint"
              }
            />
            {refused?.problem === "email" ? (
              <FieldError id="cleaner-email-error">{t("emailWrong")}</FieldError>
            ) : (
              <Description id="cleaner-email-hint">{t("emailHint")}</Description>
            )}
          </div>
        </div>
        <fieldset>
          <legend className="text-sm font-semibold">{t("homes")}</legend>
          <p className="mt-0.5 text-xs text-muted">{t("homesHint")}</p>
          <div className="mt-2.5 flex flex-wrap gap-2">
            {homes.map((h) => (
              <label
                key={h.id}
                className="inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-full border border-border-control px-3.5 text-sm has-checked:border-accent has-checked:bg-selected has-checked:ring-1 has-checked:ring-accent has-focus-visible:outline-2 has-focus-visible:outline-accent pointer-coarse:min-h-11"
              >
                <input
                  type="checkbox"
                  name="home"
                  value={h.id}
                  checked={mine.includes(h.id)}
                  onChange={(e) =>
                    setMine((x) => (e.target.checked ? [...x, h.id] : x.filter((y) => y !== h.id)))
                  }
                  className="sr-only"
                />
                <bdi className="font-medium">{h.title}</bdi>
                {h.whose ? (
                  <span className="text-xs text-muted">{t("now", { name: h.whose })}</span>
                ) : null}
              </label>
            ))}
          </div>
        </fieldset>
        {d.email.trim() ? (
          <label className="flex items-center gap-2.5 text-sm">
            <input
              type="checkbox"
              name="mail"
              checked={mail}
              onChange={(e) => setMail(e.target.checked)}
              className="h-4.5 w-4.5 shrink-0 rounded-md border-border accent-accent"
            />
            {t("mail")}
          </label>
        ) : null}
        <div className="flex flex-wrap items-center gap-3">
          <SubmitButton disabled={saving} testId="save-cleaner">
            {saving ? t("saving") : d.id ? t("save") : t("add")}
          </SubmitButton>
          <Link
            href="/operations/cleaners"
            className="text-sm font-semibold text-muted hover:underline"
          >
            {t("cancel")}
          </Link>
        </div>
      </FormStack>
    </form>
  );
}
