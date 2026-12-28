"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import Link from "@/components/link";
import { Button, Checkbox, Chip, Textarea, announce } from "@/components/ui";
import { channelLabel, elapsed, languageName } from "@/lib/format";
import type { WaitingGuest } from "@/server/today";
import { AnswerCards } from "@/app/(console)/inbox/answer-cards";
import { waitingReplyAction } from "@/app/(console)/inbox/inbox.actions";
import { keepPromises } from "@/app/(console)/inbox/keep-promises";
import {
  composed,
  promises,
  recommended,
  swapParagraph,
  type Choices,
} from "@/app/(console)/inbox/reply-text";
import { answerGuestAction } from "@/app/(console)/today.actions";

/** The reply waits this long before it leaves, so "Undo" can still catch it (the server waits too). */
const LEAVES_AFTER_MS = 30_000;

/** The most urgent guests, each with the reply already written: read it, change it, send it. */
export function GuestsPanel({
  guests,
  waiting,
  canSend,
}: {
  guests: readonly WaitingGuest[];
  /** Everybody who waits, also those not shown here. */
  waiting: number;
  canSend: boolean;
}) {
  const t = useTranslations("today");
  const more = waiting - guests.length;
  return (
    <div className="flex flex-col gap-4">
      <ul className="flex flex-col gap-4 divide-y divide-border">
        {guests.map((g) => (
          <GuestCard key={g.threadId} g={g} canSend={canSend} />
        ))}
      </ul>
      {more > 0 ? (
        <Link href="/inbox?view=needs_reply" className="text-[13px] font-semibold underline">
          {t("guests.more", { n: more })}
        </Link>
      ) : null}
    </div>
  );
}

type Sending =
  | { step: "write" }
  | { step: "busy" }
  | { step: "leaving"; messageId: string; undo: () => Promise<void> }
  | { step: "sent" };

function GuestCard({ g, canSend }: { g: WaitingGuest; canSend: boolean }) {
  const t = useTranslations("today");
  const tr = useTranslations("replies");
  const locale = useLocale();
  const router = useRouter();
  const box = useId();
  const [choices, setChoices] = useState<Choices>(() => recommended(g.answers));
  const [text, setText] = useState(() => g.answers.draft);
  const [touched, setTouched] = useState(false);
  const [keep, setKeep] = useState(true);
  const [state, setState] = useState<Sending>({ step: "write" });
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // leaving the page does not stop the reply: the worker sends it when its half minute is over
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const at = { threadId: g.threadId, propertyId: g.propertyId };

  const choose = (card: number, key: string | null) => {
    const next = choices.map((c, i) => (i === card ? key : c));
    const options = g.answers.cards[card]?.options ?? [];
    const words = (k: string | null | undefined) => options.find((o) => o.key === k)?.text ?? "";
    setChoices(next);
    setText(
      touched && text.trim() !== ""
        ? swapParagraph(text, words(choices[card]), words(key), g.answers.closing)
        : composed(g.answers, next),
    );
  };

  const x = promises(g.answers, choices, g.known);
  const promised = Boolean(x.checkIn || x.checkOut || x.house.length > 0);

  const send = async () => {
    setState({ step: "busy" });
    setNote(null);
    try {
      const { messageId } = await answerGuestAction({
        ...at,
        body: text.trim(),
        asks: g.answers.cards.flatMap((c, i) => (choices[i] ? [c.ask.kind] : [])),
      });
      let undo = async () => {};
      if (promised && keep) {
        try {
          undo = (await keepPromises({ ...g, bookingId: g.bookingId }, x)).undo;
          setNote({
            text: x.checkIn
              ? tr("agreedIn", { time: x.checkIn })
              : x.checkOut
                ? tr("agreedOut", { time: x.checkOut })
                : tr("remembered"),
          });
        } catch {
          setNote({ text: tr("notWritten"), error: true });
        }
      }
      setState({ step: "leaving", messageId, undo });
      announce(t("guests.leaving", { name: g.guest }));
      timer.current = setTimeout(() => {
        void waitingReplyAction({ ...at, messageId, what: "now" })
          .catch(() => null)
          .then(() => {
            setState({ step: "sent" });
            router.refresh();
          });
      }, LEAVES_AFTER_MS);
    } catch {
      setState({ step: "write" });
      setNote({ text: t("failed"), error: true });
    }
  };

  const takeBack = async (s: Extract<Sending, { step: "leaving" }>) => {
    if (timer.current) clearTimeout(timer.current);
    setState({ step: "busy" });
    const back = await waitingReplyAction({ ...at, messageId: s.messageId, what: "back" }).catch(
      () => null,
    );
    if (!back) {
      setState({ step: "sent" });
      setNote({ text: t("guests.tooLate") });
      return;
    }
    await s.undo().catch(() => undefined);
    setState({ step: "write" });
    setNote({ text: t("guests.back") });
    announce(t("guests.back"));
  };

  const drafted = !touched && text !== "" && g.answers.draft !== "";
  return (
    <li className="flex flex-col gap-3 pt-4 first:pt-0" data-testid="waiting-guest">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <p className="min-w-0 text-sm">
          <strong className="font-semibold" dir="auto">
            {g.guest}
          </strong>{" "}
          <span className="text-[12.5px] text-muted">
            {g.place} · {channelLabel(g.channel, t("direct"))} ·{" "}
            {t("guests.ago", { ago: elapsed(g.at, new Date(), locale) })}
          </span>
        </p>
        <Link
          href={`/inbox?thread=${g.threadId}`}
          className="text-[12.5px] font-semibold text-accent hover:underline"
        >
          {t("guests.open")}
        </Link>
      </div>
      <blockquote
        dir="auto"
        className="max-h-32 overflow-y-auto rounded-2xl rounded-ss-md bg-default px-3.5 py-2.5 text-sm leading-relaxed whitespace-pre-line"
      >
        {g.said}
      </blockquote>
      {state.step === "sent" || state.step === "leaving" ? (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <p>
            <Chip size="sm" color="success" className="me-2">
              ✓
            </Chip>
            {t(state.step === "sent" ? "guests.sent" : "guests.leaving", { name: g.guest })}
          </p>
          {state.step === "leaving" ? (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void takeBack(state)}
              data-testid="call-back"
            >
              {t("undo")}
            </Button>
          ) : null}
        </div>
      ) : (
        <>
          {g.answers.cards.length > 0 ? (
            <AnswerCards
              answers={g.answers}
              choices={choices}
              onChoose={choose}
              propertyId={g.propertyId}
              bookingId={g.bookingId}
            />
          ) : null}
          {canSend ? (
            <div className="flex flex-col gap-2">
              <label htmlFor={box} className="sr-only">
                {t("guests.reply", { name: g.guest })}
              </label>
              <Textarea
                id={box}
                value={text}
                onChange={(e) => {
                  setText(e.target.value);
                  setTouched(e.target.value.trim() !== "");
                }}
                rows={Math.min(9, Math.max(3, text.split("\n").length + 1))}
                dir={text === "" ? undefined : "auto"}
                placeholder={t("guests.reply", { name: g.guest })}
                data-testid="today-reply"
              />
              {promised && text.trim() !== "" ? (
                <Checkbox checked={keep} onChange={setKeep} className="items-start text-[13px]">
                  <span>
                    {[
                      ...(x.checkIn ? [tr("willAgreeIn", { time: x.checkIn })] : []),
                      ...(x.checkOut ? [tr("willAgreeOut", { time: x.checkOut })] : []),
                      ...x.house.map((h) =>
                        tr("willRemember", {
                          place: g.place,
                          ask: tr(`asks.${h.ask}`),
                          answer: h.answer,
                        }),
                      ),
                    ].join(" ")}
                  </span>
                </Checkbox>
              ) : null}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="min-w-0 flex-[1_1_14rem] text-[12.5px] text-muted">
                  {drafted
                    ? t("guests.written", { language: languageName(g.answers.language, locale) })
                    : g.answers.draft === ""
                      ? t("guests.yours")
                      : null}
                </p>
                <Button
                  size="sm"
                  onClick={() => void send()}
                  disabled={state.step === "busy" || text.trim() === ""}
                  data-testid="today-send"
                >
                  {state.step === "busy" ? t("working") : t("guests.send", { name: g.guest })}
                </Button>
              </div>
            </div>
          ) : null}
        </>
      )}
      {note ? (
        <p
          role={note.error ? "alert" : undefined}
          className={note.error ? "text-[13px] font-medium text-danger" : "text-[13px] text-muted"}
        >
          {note.text}
        </p>
      ) : null}
    </li>
  );
}
