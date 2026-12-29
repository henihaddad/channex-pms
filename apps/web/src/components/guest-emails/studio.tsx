"use client";

import { useId, useMemo, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import {
  exampleLetter,
  GUEST_LANGUAGES,
  parseHostContact,
  writeMail,
  type GuestLanguage,
  type GuestTemplate,
} from "@pms/core";
import {
  Alert,
  Button,
  Card,
  Description,
  FieldError,
  Input,
  Label,
  Segmented,
  Select,
  cn,
  useToast,
} from "@/components/ui";
import Link from "@/components/link";
import {
  saveGuestContact,
  sendMeALetter,
  type GuestEmailsPage,
} from "@/app/(console)/settings/guest-emails/guest-emails.actions";
import { LetterFrame } from "./letter-frame";

/** Every letter a direct guest can get, in the order they would. */
const LETTERS = [
  ["confirmed", "booking_confirmation"],
  ["changed", "booking_confirmation"],
  ["cancelled", "booking_cancelled"],
  ["received", "payment_received"],
  ["soon", "payment_soon"],
  ["due", "payment_due"],
  ["reminder", "payment_reminder"],
  ["declined", "payment_declined"],
  ["deposit", "deposit_due"],
  ["deposit_left", "deposit_held"],
  ["deposit_settled", "deposit_settled"],
  ["message", "guest_message"],
  ["unfinished", "booking_abandoned"],
  ["returned", "payment_returned"],
] as const satisfies ReadonlyArray<readonly [string, GuestTemplate]>;
type LetterKey = (typeof LETTERS)[number][0];

export interface LanguageChoice {
  code: GuestLanguage;
  name: string;
}

/**
 * How guests reach the host on the left, the letters they get on the right. Every letter typed
 * on the left is in the picture at once, so nobody saves a signature to find out how it looks.
 */
export function GuestEmailStudio({
  page,
  languages,
  language: first,
}: {
  page: GuestEmailsPage;
  languages: LanguageChoice[];
  /** The one to start with: the reader’s own, when guests are written to in it. */
  language: GuestLanguage;
}) {
  const t = useTranslations("guestEmails");
  const id = useId();
  const saved = {
    email: page.contact.email ?? "",
    phone: page.contact.phone ?? "",
    signature: page.contact.signature ?? "",
  };
  const [contact, setContact] = useState(saved);
  const [kept, setKept] = useState(saved);
  const [bad, setBad] = useState<ReadonlyArray<"email" | "phone">>([]);
  const [letter, setLetter] = useState<LetterKey>("confirmed");
  const [language, setLanguage] = useState<GuestLanguage>(first);
  const [placeId, setPlaceId] = useState(page.places[0]?.id ?? "");
  const [size, setSize] = useState<"desktop" | "phone">("desktop");
  const [saving, startSaving] = useTransition();
  const [sending, startSending] = useTransition();
  const [toast, show] = useToast();

  const place = page.places.find((p) => p.id === placeId) ?? page.places[0];
  const template = LETTERS.find(([key]) => key === letter)![1];
  const mail = useMemo(
    () =>
      place
        ? writeMail(
            exampleLetter(
              template,
              language,
              { ...place, contact: parseHostContact(contact) },
              { today: page.today, appUrl: page.appUrl, changed: letter === "changed" },
            ),
            { appUrl: page.appUrl, product: "" },
          )
        : null,
    [place, template, language, contact, letter, page.today, page.appUrl],
  );
  const dirty = JSON.stringify(contact) !== JSON.stringify(kept);
  const type = (key: keyof typeof contact) => (value: string) => {
    setContact((c) => ({ ...c, [key]: value }));
    setBad((b) => b.filter((x) => x !== key));
  };

  const save = () =>
    startSaving(async () => {
      const r = await saveGuestContact(contact);
      setBad(r.ok ? [] : r.wrong);
      if (!r.ok) return;
      setKept(contact);
      show({ text: t("reach.saved") });
    });
  const copy = () =>
    startSending(async () => {
      if (!place) return;
      const { sentTo } = await sendMeALetter({
        template,
        changed: letter === "changed",
        language,
        propertyId: place.id,
        contact,
      }).catch(() => ({ sentTo: null }));
      show(
        sentTo
          ? { text: t("copy.sent", { email: sentTo }) }
          : { text: t("copy.failed"), error: true },
      );
    });

  const field = (key: "email" | "phone" | "signature", props: { type: string; hint: string }) => (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={`${id}-${key}`}>{t(`reach.${key}`)}</Label>
      <Input
        id={`${id}-${key}`}
        type={props.type}
        dir={contact[key] === "" || key === "signature" ? undefined : "ltr"}
        autoComplete="off"
        value={contact[key]}
        disabled={!page.mayChange}
        maxLength={key === "email" ? 254 : key === "phone" ? 40 : 80}
        aria-invalid={bad.some((b) => b === key) || undefined}
        aria-describedby={`${id}-${key}-hint`}
        onChange={(e) => type(key)(e.target.value)}
        data-testid={`contact-${key}`}
      />
      {bad.some((b) => b === key) ? (
        <FieldError>{t(`reach.wrong.${key === "email" ? "email" : "phone"}`)}</FieldError>
      ) : null}
      <Description id={`${id}-${key}-hint`}>{props.hint}</Description>
    </div>
  );

  return (
    <div className="grid items-start gap-6 min-[75rem]:grid-cols-[20rem_minmax(0,1fr)]">
      <Card title={t("reach.title")} className="min-[75rem]:sticky min-[75rem]:top-6">
        <form
          className="flex flex-col gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          {field("email", {
            type: "email",
            hint: t(contact.email.trim() ? "reach.emailHint" : "reach.noEmail"),
          })}
          {field("phone", { type: "tel", hint: t("reach.phoneHint") })}
          {field("signature", { type: "text", hint: t("reach.signatureHint") })}
          {page.mayChange ? (
            <Button
              type="submit"
              className="self-start"
              disabled={saving || !dirty}
              aria-busy={saving || undefined}
              data-testid="save-contact"
            >
              {saving ? t("reach.saving") : t("reach.save")}
            </Button>
          ) : (
            <Description>{t("reach.notYours")}</Description>
          )}
        </form>
      </Card>

      {place && mail ? (
        <Card className="min-w-0" data-testid="letter" data-letter={letter}>
          <div className="flex flex-col gap-4">
            <fieldset className="flex flex-wrap gap-2" data-testid="pick-letter">
              <legend className="mb-2 text-sm font-semibold">{t("pick.letter")}</legend>
              {LETTERS.map(([key]) => (
                <label
                  key={key}
                  className={cn(
                    "relative inline-flex min-h-8.5 cursor-pointer items-center rounded-full border px-3.5 text-sm font-semibold transition-colors select-none has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent pointer-coarse:min-h-11",
                    key === letter
                      ? "border-foreground bg-foreground text-background"
                      : "border-border text-muted hover:border-foreground/40 hover:text-foreground",
                  )}
                >
                  <input
                    type="radio"
                    name={`${id}-letter`}
                    value={key}
                    checked={key === letter}
                    onChange={() => setLetter(key)}
                    className="absolute inset-0 cursor-pointer opacity-0"
                  />
                  {t(`letters.${key}.name`)}
                </label>
              ))}
            </fieldset>
            <p className="text-sm text-muted" data-testid="letter-when">
              {t(`letters.${letter}.when`)}
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <Select
                label={t("pick.language")}
                value={language}
                onChange={(v) => setLanguage(GUEST_LANGUAGES.find((l) => l === v) ?? "en")}
                options={languages.map((l) => ({ value: l.code, label: l.name }))}
                testId="pick-language"
              />
              {page.places.length > 1 ? (
                <Select
                  label={t("pick.place")}
                  value={place.id}
                  onChange={setPlaceId}
                  options={page.places.map((p) => ({ value: p.id, label: p.property }))}
                  testId="pick-place"
                />
              ) : null}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <Segmented
                label={t("pick.size")}
                size="sm"
                value={size}
                onChange={setSize}
                options={[
                  { value: "desktop", label: t("pick.desktop") },
                  { value: "phone", label: t("pick.phone") },
                ]}
                testId="pick-size"
                className="max-sm:hidden"
              />
              {page.sends && page.you ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={copy}
                  disabled={sending}
                  aria-busy={sending || undefined}
                  data-testid="send-me"
                >
                  {sending ? t("copy.sending") : t("copy.send")}
                </Button>
              ) : null}
            </div>
            <div className="overflow-hidden rounded-card border border-border">
              <dl className="flex flex-col gap-1 border-b border-border bg-surface-secondary px-4 py-3 text-sm">
                <Line label={t("view.from")}>
                  <bdi className="font-semibold">{mail.fromName}</bdi>{" "}
                  <bdi dir="ltr" className="text-muted">
                    {page.from}
                  </bdi>
                </Line>
                <Line label={t("view.answers")}>
                  {mail.replyTo ? <bdi dir="ltr">{mail.replyTo}</bdi> : t("view.nobody")}
                </Line>
                <Line label={t("view.subject")}>
                  <bdi lang={language} className="font-semibold" data-testid="letter-subject">
                    {mail.subject}
                  </bdi>
                </Line>
              </dl>
              <LetterFrame
                html={mail.html}
                title={mail.subject}
                phone={size === "phone"}
                testId="letter-frame"
              />
            </div>

            <Description>
              {t.rich("view.look", {
                a: (words) => (
                  <Link
                    href={`/properties/${place.id}/booking-engine`}
                    className="font-semibold text-accent underline-offset-2 hover:underline"
                  >
                    {words}
                  </Link>
                ),
              })}
            </Description>
          </div>
        </Card>
      ) : (
        <Alert tone="info">{t("noPlace")}</Alert>
      )}
      {toast}
    </div>
  );
}

function Line({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-3">
      <dt className="w-24 shrink-0 text-muted">{label}</dt>
      <dd className="min-w-0 wrap-break-word">{children}</dd>
    </div>
  );
}
