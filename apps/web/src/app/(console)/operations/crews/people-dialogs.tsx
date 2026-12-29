"use client";

import {
  useState,
  useSyncExternalStore,
  useTransition,
  type ComponentProps,
  type FormEvent,
} from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import {
  isMailAddress,
  LINK_LANGUAGES,
  onlyCallingCode,
  phoneDigits,
  type LinkLanguage,
} from "@pms/core";
import { CopyButton } from "@/components/copy-button";
import { useLeft } from "@/components/left-work";
import Link from "@/components/link";
import {
  AnchorButton,
  announce,
  Button,
  Dialog,
  Field,
  FieldError,
  Label,
  Segmented,
  Select,
} from "@/components/ui";
import { useChange } from "@/components/use-change";
import { languageName } from "@/lib/format";
import type { CrewsPage } from "@/server/crews";
import type { LinkPerson, LinksView, LinkToSend } from "@/server/links";
import { workOf, type Ask, type Show, type WhySent } from "./people";
import {
  addPersonAction,
  changePersonAction,
  mailLinkAction,
  newLinkAction,
  removePersonAction,
} from "./people.actions";
import { cleansRegularly } from "./regular";
import { placesOf, WhichCleans, whichOf, type Which } from "./which-cleans";

type Answer<T> = (T & { error?: undefined }) | { error: string };
/** One request at a time; whatever stands in its way is said where it was asked. */
export function useAct(failed: (words: string) => void) {
  const t = useTranslations("byLink.errors");
  const [busy, start] = useTransition();
  const act = <T,>(run: () => Promise<Answer<T>>, done: (answer: T) => void) =>
    start(async () => {
      try {
        const answer = await run();
        if (answer.error !== undefined) failed(answer.error);
        else done(answer);
      } catch {
        failed(t("failed"));
      }
    });
  return { act, busy };
}

type Wrong = Partial<Record<"name" | "phone" | "email", string>>;

/** Somebody new, or what is written down about somebody: who they are, and how they are reached. */
export function Details({
  links,
  page,
  who,
  ask,
  show,
}: {
  links: LinksView;
  page: CrewsPage;
  who: LinkPerson | null;
  ask: Ask;
  show: Show;
}) {
  const t = useTranslations("byLink");
  const locale = useLocale();
  const left = useLeft();
  const router = useRouter();
  const [name, setName] = useState(who?.name ?? "");
  const [roleKey, setRoleKey] = useState(who?.roleKey ?? links.roles[0]!);
  const [language, setLanguage] = useState<LinkLanguage>(who?.language ?? links.start.language);
  const [phone, setPhone] = useState(who?.phone ?? links.start.phone);
  const [email, setEmail] = useState(who?.email ?? "");
  const [crewId, setCrewId] = useState("");
  const { crews, habits, regulars, me } = page;
  const [was] = useState<Which>(() => {
    const now = whichOf(cleansRegularly(habits, who?.id));
    // the first one who cleans does so everywhere, unless the host says otherwise
    const first = who === null && habits.all.who === null && regulars.every((p) => p.id === me);
    return first ? { ...now, kind: "all" } : now;
  });
  const [which, setWhich] = useState(was);
  const [wrong, setWrong] = useState<Wrong>({});
  const [error, setError] = useState<string | null>(null);
  const { act, busy } = useAct(setError);
  const send = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    const digits = onlyCallingCode(phone) ? null : phoneDigits(phone);
    const mail = email.trim();
    const found: Wrong = {
      ...(name.trim() === "" ? { name: t("form.nameMissing") } : {}),
      ...(digits === null && !onlyCallingCode(phone) ? { phone: t("form.phoneWrong") } : {}),
      ...(mail !== "" && !isMailAddress(mail) ? { email: t("form.emailWrong") } : {}),
    };
    setWrong(found);
    const first = (["name", "phone", "email"] as const).find((k) => found[k]);
    if (first) return e.currentTarget.querySelector<HTMLElement>(`[name="${first}"]`)?.focus();
    const said = { name: name.trim(), roleKey, language, phone: digits, email: mail || null };
    if (who === null)
      return act(
        () => addPersonAction({ ...said, at: placesOf(which), crewId: crewId || null }),
        ({ link, theirs }) => ask({ at: "send", link, why: "fresh", theirs }),
      );
    act(
      () =>
        changePersonAction({
          ...said,
          userId: who.id,
          ...(which === was ? {} : { at: placesOf(which) }),
        }),
      (r) => {
        ask(null);
        const back = r.left && left(r.left);
        const agreed = r.followed && r.followed.stay > 0;
        show({
          text: [
            t("said.changed", { name: said.name }),
            r.followed?.moved ? t("said.moved", { count: r.followed.moved }) : null,
            agreed ? t("said.agreed", { count: r.followed!.stay }) : null,
            back,
          ]
            .filter(Boolean)
            .join(" "),
          ...(r.left?.cleans
            ? { action: { label: t("said.open"), run: () => router.push("/operations") } }
            : {}),
        });
      },
    );
  };
  return (
    <Dialog
      open
      onClose={() => ask(null)}
      title={who ? who.name : t("form.title")}
      description={who ? undefined : t("form.lead")}
      testId="person-form"
    >
      <form noValidate onSubmit={send} className="flex flex-col gap-4">
        <Field
          label={t("form.name")}
          name="name"
          value={name}
          onChange={setName}
          error={wrong.name}
          maxLength={80}
          autoComplete="off"
          dir="auto"
        />
        {links.roles.length > 1 ? (
          <div className="flex flex-col items-start gap-1.5">
            <Label>{t("form.does")}</Label>
            <Segmented
              label={t("form.does")}
              value={roleKey}
              onChange={setRoleKey}
              options={links.roles.map((r) => ({
                value: r,
                label: t(`work.${workOf({ roleKey: r })}`),
              }))}
              testId="person-work"
            />
          </div>
        ) : null}
        <Field
          label={t("form.phone")}
          name="phone"
          type="tel"
          inputMode="tel"
          required={false}
          value={phone}
          onChange={setPhone}
          description={t("form.phoneHint")}
          error={wrong.phone}
          maxLength={40}
          autoComplete="off"
          dir="ltr"
        />
        <Select
          name="language"
          label={t("form.language")}
          description={t("form.languageHint")}
          value={language}
          onChange={(v) => setLanguage(v as LinkLanguage)}
          options={LINK_LANGUAGES.map((l) => ({ value: l, label: languageName(l, locale) }))}
          testId="person-language"
        />
        <Field
          label={t("form.email")}
          name="email"
          type="email"
          inputMode="email"
          required={false}
          value={email}
          onChange={setEmail}
          description={t("form.emailHint")}
          error={wrong.email}
          maxLength={254}
          spellCheck={false}
          autoComplete="off"
          dir="ltr"
        />
        {roleKey === "cleaner" && habits.places.length > 0 ? (
          <WhichCleans page={page} who={who?.id} value={which} onChange={setWhich} />
        ) : null}
        {who === null && roleKey === "cleaner" && crews.length > 0 ? (
          <Select
            name="crew"
            label={t("form.crew")}
            value={crewId}
            onChange={setCrewId}
            options={[
              { value: "", label: t("form.noCrew") },
              ...crews.map((c) => ({ value: c.id, label: c.name })),
            ]}
          />
        ) : null}
        {error ? <FieldError>{error}</FieldError> : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" onClick={() => ask(null)}>
            {t("form.cancel")}
          </Button>
          <Button
            type="submit"
            disabled={busy}
            aria-busy={busy || undefined}
            data-testid="person-save"
          >
            {busy ? t("form.saving") : t(who ? "form.save" : "form.go")}
          </Button>
        </div>
      </form>
      {who ? (
        <div className="flex flex-col gap-4 border-t border-border pt-4">
          <div>
            <p className="text-sm text-muted">{t("renew.hint")}</p>
            <Button
              variant="secondary"
              size="sm"
              className="mt-2"
              onClick={() => ask({ at: "renew", who })}
              data-testid="link-renew"
            >
              {t("renew.open")}
            </Button>
          </div>
          <Button
            variant="danger"
            size="sm"
            className="self-start"
            onClick={() => ask({ at: "remove", who })}
            data-testid="person-remove"
          >
            {t("remove.open")}
          </Button>
        </div>
      ) : (
        <p className="border-t border-border pt-4 text-sm text-muted">
          {t.rich("form.account", {
            link: (chunks) => (
              <Link
                href="/settings/members"
                className="font-semibold text-accent underline underline-offset-2"
              >
                {chunks}
              </Link>
            ),
          })}
        </p>
      )}
    </Dialog>
  );
}

const never = () => () => undefined;
const canShare = () => typeof navigator.share === "function";

const SAYS = {
  fresh: { title: "title", lead: "fresh" },
  again: { title: "title", lead: "lead" },
  clean: { title: "askTitle", lead: "askLead" },
  day: { title: "dayTitle", lead: "dayLead" },
} as const satisfies Record<WhySent, { title: string; lead: string }>;

/** A button for a message to somebody with a link: it gets the words, then shows the ways to send them. */
export function SendThem({
  get,
  why,
  ...button
}: {
  get: () => Promise<Answer<{ link: LinkToSend }>>;
  why: WhySent;
} & Omit<ComponentProps<typeof Button>, "onClick" | "disabled">) {
  const { toast, show } = useChange();
  const { act, busy } = useAct((error) => show({ text: error, error: true }));
  const [link, setLink] = useState<LinkToSend | null>(null);
  return (
    <>
      <Button
        {...button}
        disabled={busy}
        aria-busy={busy || undefined}
        onClick={() => act(get, (r) => setLink(r.link))}
      />
      {link ? <SendLink link={link} why={why} onClose={() => setLink(null)} show={show} /> : null}
      {toast}
    </>
  );
}

/**
 * The ways to hand somebody their link. A chat opens with the words written, in the language of
 * whoever reads them, and it is the person of the office who sends it: a message from a number
 * they know is opened, one from a stranger is not.
 */
export function SendLink({
  link,
  why,
  theirs = 0,
  onClose,
  show,
}: {
  link: LinkToSend;
  why: WhySent;
  /** Cleans to come that became theirs with the place they clean regularly. */
  theirs?: number | undefined;
  onClose: () => void;
  show: Show;
}) {
  const t = useTranslations("byLink.share");
  const shares = useSyncExternalStore(never, canShare, () => false);
  const [code, setCode] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { act, busy } = useAct(setError);
  const { name, words, phone, email, url } = link;
  const written = encodeURIComponent(words);
  return (
    <Dialog
      open
      onClose={onClose}
      title={t(SAYS[why].title, { name })}
      description={t(SAYS[why].lead, { name })}
      testId="link-send"
      footer={
        <Button variant="secondary" onClick={onClose}>
          {t("done")}
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        {theirs > 0 ? (
          <p className="text-sm" data-testid="theirs-already">
            {t("theirs", { count: theirs })}
          </p>
        ) : null}
        <blockquote
          dir="auto"
          className="rounded-card bg-default px-4 py-3 text-sm leading-relaxed whitespace-pre-line text-foreground wrap-anywhere"
          data-testid="link-words"
        >
          {words}
        </blockquote>
        <div className="flex flex-wrap gap-2">
          <AnchorButton
            variant="primary"
            href={`https://wa.me/${phone ?? ""}?text=${written}`}
            target="_blank"
            rel="noreferrer"
            data-testid="send-whatsapp"
          >
            WhatsApp
          </AnchorButton>
          <AnchorButton
            href={`sms:${phone ? `+${phone}` : ""}?&body=${written}`}
            className="hidden pointer-coarse:inline-flex"
            data-testid="send-sms"
          >
            SMS
          </AnchorButton>
          {shares ? (
            <Button
              variant="secondary"
              onClick={() => navigator.share({ text: words }).catch(() => undefined)}
            >
              {t("more")}
            </Button>
          ) : null}
          {email ? (
            <Button
              variant="secondary"
              disabled={busy}
              aria-busy={busy || undefined}
              onClick={() =>
                act(
                  () => mailLinkAction({ userId: link.id }),
                  (r) => {
                    const text = t("mailed", { email: r.email });
                    onClose();
                    announce(text);
                    show({ text });
                  },
                )
              }
              data-testid="send-mail"
            >
              {t(busy ? "mailing" : "mail")}
            </Button>
          ) : null}
          <CopyButton value={url} label={t("copy")} copied={t("copied")} testId="copy-link" />
          <Button
            variant="secondary"
            aria-expanded={code}
            onClick={() => setCode((x) => !x)}
            data-testid="show-code"
          >
            {t("code")}
          </Button>
        </div>
        {code ? (
          <figure className="flex flex-col items-center gap-2">
            <svg
              role="img"
              aria-label={t("codeOf", { name })}
              viewBox={`0 0 ${String(link.code.size)} ${String(link.code.size)}`}
              shapeRendering="crispEdges"
              className="block size-56 rounded-lg bg-white"
              data-testid="link-code"
            >
              <path d={link.code.path} fill="#000" />
            </svg>
            <figcaption className="text-center text-sm text-muted">{t("codeHint")}</figcaption>
          </figure>
        ) : null}
        {error ? <FieldError>{error}</FieldError> : null}
        <p className="text-sm text-muted">{t("key", { name })}</p>
      </div>
    </Dialog>
  );
}

/** Another link: asked first, because the one they have stops at once. */
export function MakeNewLink({ who, ask }: { who: LinkPerson; ask: Ask }) {
  const t = useTranslations("byLink.renew");
  const [error, setError] = useState<string | null>(null);
  const { act, busy } = useAct(setError);
  return (
    <Dialog
      open
      onClose={() => ask(null)}
      title={t("title", { name: who.name })}
      testId="link-question"
      footer={
        <>
          <Button variant="secondary" onClick={() => ask(null)}>
            {t("keep")}
          </Button>
          <Button
            disabled={busy}
            aria-busy={busy || undefined}
            onClick={() =>
              act(
                () => newLinkAction({ userId: who.id }),
                ({ link }) => ask({ at: "send", link, why: "again" }),
              )
            }
            data-testid="link-answer"
          >
            {t("confirm")}
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-sm text-foreground">
        <p>{t("body", { name: who.name })}</p>
        {error ? <FieldError>{error}</FieldError> : null}
      </div>
    </Dialog>
  );
}

/** Off the team: the link ends, and the work goes back to be given to somebody else. */
export function TakeOff({ who, ask, show }: { who: LinkPerson; ask: Ask; show: Show }) {
  const t = useTranslations("byLink");
  const left = useLeft();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const { act, busy } = useAct(setError);
  return (
    <Dialog
      open
      onClose={() => ask(null)}
      title={t("remove.title", { name: who.name })}
      testId="link-question"
      footer={
        <>
          <Button variant="secondary" onClick={() => ask(null)}>
            {t("remove.keep")}
          </Button>
          <Button
            variant="danger"
            disabled={busy}
            aria-busy={busy || undefined}
            onClick={() =>
              act(
                () => removePersonAction({ userId: who.id }),
                (r) => {
                  ask(null);
                  show({
                    text: [t("said.removed", { name: who.name }), left(r.left)]
                      .filter(Boolean)
                      .join(" "),
                    ...(r.left.cleans > 0
                      ? { action: { label: t("said.open"), run: () => router.push("/operations") } }
                      : {}),
                  });
                },
              )
            }
            data-testid="link-answer"
          >
            {t("remove.confirm")}
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-sm text-foreground">
        <p>{t("remove.body", { name: who.name })}</p>
        {error ? <FieldError>{error}</FieldError> : null}
      </div>
    </Dialog>
  );
}
