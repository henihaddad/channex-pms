import { getLocale, getTranslations } from "next-intl/server";
import { DEFAULT_SLA, detectLanguage, hasLeft } from "@pms/core";
import { Dotted } from "@/components/dotted";
import { SentFiles } from "@/components/sent-files";
import { SubmitButton, cn } from "@/components/ui";
import { elapsed, languageName, stay } from "@/lib/format";
import { firstOf } from "@/server/guest-name";
import { sentFiles } from "@/server/message-files";
import {
  answerNeededAction,
  retryMessageAction,
  setThreadStateAction,
  type ThreadView,
} from "./inbox.actions";
import { MessageTranslation } from "./message-translation";
import type { ThreadWords } from "./words";
import { WrongAnswer } from "./wrong-answer";

/**
 * The messages as a chat (spec 09 §9.2): who wrote each one, by which rule or from which part of
 * the guide when nobody pressed send, and whether it left.
 */
export async function ThreadMessages({ open, words }: { open: ThreadView; words: ThreadWords }) {
  const t = await getTranslations("inbox");
  const tr = await getTranslations("replies");
  const who = await getTranslations("guests");
  const locale = await getLocale();
  const { detail } = open;
  const ids = (
    <>
      <input type="hidden" name="threadId" value={detail.id} />
      <input type="hidden" name="propertyId" value={detail.propertyId} />
    </>
  );
  // replies that have not left stand below, with what can be done about them
  const shown = detail.messages.filter(hasLeft);
  const last = [...shown].reverse().find((m) => m.kind === "guest_message");
  const lastInbound = [...shown]
    .reverse()
    .find((m) => m.kind === "guest_message" && m.direction === "inbound");
  const theirs = last !== undefined && last === lastInbound && last.authorType === "guest";
  const { assistant } = open.desk;
  const model = assistant.features.includes("translate") ? assistant.name : null;
  /** Worth translating: their words are in another language, or in one we cannot name. */
  const foreign = (body: string): { language: string | null } | null => {
    const language = detectLanguage(body);
    if (language !== null) return language === locale ? null : { language };
    return (body.match(/\p{L}{2,}/gu) ?? []).length >= 4 ? { language: null } : null;
  };
  const override = (needed: "0" | "1", label: string, testId: string) => (
    <form action={answerNeededAction} className="inline">
      {ids}
      <input type="hidden" name="needed" value={needed} />
      <button type="submit" className="font-semibold underline" data-testid={testId}>
        {label}
      </button>
    </form>
  );
  // Booking.com keeps score of unanswered messages, so there the answer "none" is also told to it
  const none = (label: string) =>
    open.capabilities.noReplyNeeded ? (
      <form action={setThreadStateAction} className="inline">
        {ids}
        <input type="hidden" name="state" value="no_reply_needed" />
        <button type="submit" className="font-semibold underline" data-testid="no-answer-needed">
          {label}
        </button>
      </form>
    ) : (
      override("0", label, "no-answer-needed")
    );
  return (
    <>
      {open.inquiry ? (
        <div
          className="rounded-2xl bg-accent-soft px-3 py-2 text-xs text-accent-soft-foreground"
          data-testid="inquiry-card"
        >
          <p className="font-semibold">{t(`inquiryKinds.${open.inquiry.kind}`)}</p>
          <p>
            <Dotted
              parts={[
                open.inquiry.checkIn && open.inquiry.checkOut
                  ? stay(open.inquiry.checkIn, open.inquiry.checkOut, locale)
                  : null,
                open.inquiry.guests ? t("guestsCount", { n: open.inquiry.guests }) : null,
                open.inquiry.priceText,
              ]}
            />
          </p>
          {open.inquiry.deadline ? (
            <p className="text-danger">
              {t("respondByAt", { when: words.zoned(open.inquiry.deadline, open.timeZone) })}
            </p>
          ) : null}
        </div>
      ) : null}
      {shown.map((m) => {
        // the channel's own note, not somebody's words
        if (m.authorType === "system")
          return (
            <p
              key={m.id}
              className="scroll-mt-24 self-center rounded-2xl bg-default px-2.5 py-1 text-center text-xs text-muted"
              data-testid="message"
              data-kind="system"
              {...(m === lastInbound ? { "data-last-inbound": true } : {})}
            >
              <Dotted parts={[words.said(m.body), words.when(m.sentAt, open.timeZone)]} />
            </p>
          );
        const out = m.direction === "outbound";
        const note = m.kind === "note";
        const theirWords =
          m.direction === "inbound" && m.authorType === "guest" ? foreign(m.body) : null;
        const about = (m.assist?.asks ?? []).map((a) => tr(`asks.${a}`)).join(", ");
        const byItself = open.desk.auto.given.find((g) => g.messageId === m.id);
        const author = note
          ? `${t("note")} · ${m.authorName ?? ""}`
          : m.assist?.automatic
            ? tr("automatic", { about })
            : m.authorType === "automation"
              ? [
                  t("automatic"),
                  m.automationRuleName &&
                    `${m.automationRuleName}${m.automationRuleVersion ? ` v${m.automationRuleVersion}` : ""}`,
                ]
                  .filter(Boolean)
                  .join(" · ")
              : m.authorType === "guest"
                ? firstOf(detail.guestName) || who("one.kind")
                : (m.authorName ?? t("row.you"));
        return (
          <div
            key={m.id}
            className={cn(
              "max-w-[78%] scroll-mt-24 px-3.5 py-2.5 text-sm leading-normal",
              note
                ? "max-w-full self-stretch rounded-xl bg-warning-soft"
                : out
                  ? "self-end rounded-2xl rounded-br-sm bg-accent text-white"
                  : "self-start rounded-2xl rounded-bl-sm bg-background",
            )}
            data-testid="message"
            data-kind={m.kind}
            data-delivery={m.deliveryState ?? ""}
            {...(m === lastInbound ? { "data-last-inbound": true } : {})}
          >
            {m.body.trim() ? (
              <p dir="auto" className="whitespace-pre-wrap wrap-anywhere">
                {m.body}
              </p>
            ) : null}
            {theirWords ? (
              <MessageTranslation
                threadId={detail.id}
                propertyId={detail.propertyId}
                messageId={m.id}
                body={m.body}
                language={theirWords.language}
                stored={m.translation?.language === locale ? m.translation.text : null}
                model={model}
                mayConnect={assistant.mayConnect}
              />
            ) : null}
            {m.original ? (
              <details className="mt-1.5 text-xs" data-testid="what-was-written">
                <summary className="cursor-pointer font-semibold">
                  {tr("ai.originalOf", {
                    language: languageName(m.assist?.translatedFrom ?? locale, locale),
                  })}
                </summary>
                <p dir="auto" className="mt-1 whitespace-pre-wrap wrap-anywhere">
                  {m.original}
                </p>
              </details>
            ) : null}
            <SentFiles files={sentFiles(m.attachments)} from={out ? null : author} />
            <span
              className={cn(
                "mt-1 block text-[11px]",
                out && !note ? "text-white/80" : "text-muted",
              )}
            >
              <Dotted
                parts={[
                  author,
                  m.assist?.by === "model" ? tr("ai.helped") : null,
                  words.when(m.sentAt, open.timeZone),
                  m.kind === "guest_message" && out && m.deliveryState !== "sent"
                    ? t(`delivery.${m.deliveryState ?? "queued"}`)
                    : null,
                ]}
              />
            </span>
            {byItself ? (
              <WrongAnswer
                threadId={detail.id}
                propertyId={detail.propertyId}
                messageId={m.id}
                wrong={byItself.wrong}
              />
            ) : null}
            {m.deliveryState === "failed" ? (
              <form action={retryMessageAction} className="mt-1.5 flex items-center gap-2">
                {ids}
                <input type="hidden" name="messageId" value={m.id} />
                <SubmitButton variant="secondary" size="sm">
                  {t("retry")}
                </SubmitButton>
                {m.deliveryError ? <span className="text-xs">{m.deliveryError}</span> : null}
              </form>
            ) : null}
          </div>
        );
      })}
      {theirs && detail.sla.needsReply ? (
        <span
          className={cn(
            "self-center rounded-2xl px-2.5 py-1 text-center text-xs",
            detail.sla.breached
              ? "bg-warning-soft text-warning-soft-foreground"
              : "bg-default text-muted",
          )}
          data-testid="waiting-since"
        >
          {t("repliedAgo", {
            ago: elapsed(last.sentAt, new Date(), locale),
            target: DEFAULT_SLA.firstResponseMinutes,
          })}{" "}
          · {none(tr("needed.no"))}
        </span>
      ) : null}
      {theirs && !detail.answerNeeded && detail.state === "open" ? (
        <span
          className="self-center rounded-2xl bg-default px-2.5 py-1 text-center text-xs text-muted"
          data-testid="answered-enough"
        >
          {tr("needed.not")} {override("1", tr("needed.yes"), "answer-needed")}
          {open.capabilities.noReplyNeeded ? <> · {none(tr("needed.tell"))}</> : null}
        </span>
      ) : null}
      {detail.automationHandover ? (
        <span
          className="self-center rounded-full bg-warning-soft px-2.5 py-1 text-xs text-warning-soft-foreground"
          data-testid="handover"
        >
          {t("handover")}
        </span>
      ) : null}
    </>
  );
}
