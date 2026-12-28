"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { useLocale, useTranslations } from "next-intl";
import { changedFigures, detectLanguage } from "@pms/core";
import type { ThreadAnswers } from "@pms/jobs";
import { languageName } from "@/lib/format";
import { deviceAbility, translateOnDevice } from "@/lib/device-translator";
import type { AssistantReply } from "@/server/assistant";
import { draftReplyAction, rewriteReplyAction, translateReplyAction } from "./assistant.actions";
import type { DeskAssistant, Helping } from "./assistant-menu";
import type { HelpLine, Made } from "./assistant-note";

/** `failed`: the request itself broke, so not even a reason came back. `cannot`: this browser. */
type Answer = AssistantReply | { ok: false; why: "failed" | "cannot" };
type Why = Extract<Answer, { ok: false }>["why"];

/** What another try cannot change: these need the settings, or a person. */
const FINAL: readonly Why[] = ["bad_key", "no_access", "no_model", "refused", "off", "cannot"];

/**
 * Asking for words and putting them in the box (spec 09 §9.3a). The person's text is never lost: what
 * stood there is kept for the way back, and an answer that arrives while they type waits for them.
 */
export function useHelp(p: {
  at: { threadId: string; propertyId: string };
  assistant: DeskAssistant;
  answers: ThreadAnswers;
  text: string;
  /** The words in the box are somebody's own. */
  touched: boolean;
  /** The answers chosen under the conversation, as the guest would read them. */
  chosen: readonly string[];
  box: RefObject<HTMLTextAreaElement | null>;
  put: (text: string, touched: boolean) => void;
}) {
  const t = useTranslations("replies.ai");
  const locale = useLocale();
  const { at, assistant, text, touched } = p;
  const [made, setMade] = useState<Made | null>(null);
  const [busy, setBusy] = useState<Helping | "meaning" | null>(null);
  const [open, setOpen] = useState(false);
  const [meaning, setMeaning] = useState<{ of: string; text: string } | null>(null);
  const [device, setDevice] = useState<string | null>(null);
  const [trouble, setTrouble] = useState<{ why: Why; again: () => void } | null>(null);
  // words that arrived while somebody was typing: `put` is what pressing "use it" does
  const [waiting, setWaiting] = useState<{ put: () => void } | null>(null);
  // counts the requests: an answer to one that was stopped is thrown away
  const turn = useRef(0);
  useEffect(
    () => () => {
      turn.current = -1;
    },
    [],
  );

  const guest = p.answers.unwritten ?? p.answers.language;
  const own = detectLanguage(text) ?? (touched ? locale : p.answers.language);
  const can = (f: "draft" | "rewrite" | "translate") =>
    assistant.name !== null && assistant.features.includes(f);
  const pair = own === guest ? `${guest}>${locale}` : `${own}>${guest}`;
  useEffect(() => {
    let gone = false;
    const [from, to] = pair.split(">") as [string, string];
    void deviceAbility(from, to).then((a) => {
      if (!gone) setDevice(a === "unavailable" ? null : pair);
    });
    return () => {
      gone = true;
    };
  }, [pair]);
  const onDevice = device === pair;
  const translatable = can("translate") || onDevice;

  /** The connected model first, because a guest reads the result; the browser when there is none. */
  const translate = async (
    what: string,
    from: string,
    to: string,
  ): Promise<[Answer, Made["by"]]> => {
    let answer: Answer = { ok: false, why: "cannot" };
    if (can("translate")) answer = await translateReplyAction({ ...at, text: what, to });
    if (answer.ok) return [answer, "model"];
    const here = onDevice ? await translateOnDevice(what, from, to) : null;
    if (here === null && onDevice) setDevice(null);
    return here
      ? [{ ok: true, text: here, open: [], check: changedFigures(what, here) }, "device"]
      : [answer, "model"];
  };

  const begin = (what: Helping | "meaning") => {
    setOpen(false);
    setTrouble(null);
    setWaiting(null);
    setBusy(what);
    return ++turn.current;
  };

  const help = async (how: Helping) => {
    const mine = begin(how);
    const before = text;
    const shown = p.box.current?.value;
    // writing it again starts from the same notes, not from what a model made of them
    const notes = made?.how === "draft" ? (made.wasTouched ? made.was : "") : touched ? before : "";
    let answer: Answer;
    let by: Made["by"] = "model";
    try {
      if (how === "draft")
        answer = await draftReplyAction({ ...at, decided: notes.trim() ? [notes] : [...p.chosen] });
      else if (how === "translate") [answer, by] = await translate(before, own, guest);
      else answer = await rewriteReplyAction({ ...at, text: before, how });
    } catch {
      answer = { ok: false, why: "failed" };
    }
    if (mine !== turn.current) return;
    setBusy(null);
    if (!answer.ok) {
      setTrouble({ why: answer.why, again: () => void help(how) });
      return;
    }
    const { text: words, open: points, check } = answer;
    const place = () => {
      setWaiting(null);
      setMade({
        how,
        by,
        was: how === "draft" && made?.how === "draft" ? made.was : before,
        wasTouched: how === "draft" && made?.how === "draft" ? made.wasTouched : touched,
        open: points,
        check,
        original:
          how === "translate"
            ? (made?.original ?? before)
            : how === "draft"
              ? null
              : (made?.original ?? null),
        to: how === "translate" ? guest : how === "draft" ? null : (made?.to ?? null),
      });
      p.put(words, true);
      p.box.current?.focus({ preventScroll: true });
    };
    // somebody kept typing: their words stay, and the answer is one press away
    if (p.box.current && p.box.current.value !== shown) setWaiting({ put: place });
    else place();
  };

  /** What a text in the guest's language says, for whoever is about to send it. */
  const askMeaning = async () => {
    const mine = begin("meaning");
    const of = text;
    let answer: Answer;
    try {
      [answer] = await translate(of, guest, locale);
    } catch {
      answer = { ok: false, why: "failed" };
    }
    if (mine !== turn.current) return;
    setBusy(null);
    if (answer.ok) setMeaning({ of, text: answer.text });
    else setTrouble({ why: answer.why, again: () => void askMeaning() });
  };

  const line: HelpLine | null = busy
    ? {
        tone: "busy",
        text:
          busy === "translate" || busy === "meaning"
            ? t("translating")
            : t("writing", { model: assistant.name ?? "" }),
        actions: [
          {
            label: t("stop"),
            run: () => {
              turn.current++;
              setBusy(null);
            },
          },
        ],
      }
    : waiting
      ? {
          tone: "ready",
          text: t("ready"),
          actions: [
            { label: t("use"), run: waiting.put },
            { label: t("keepMine"), run: () => setWaiting(null) },
          ],
        }
      : trouble
        ? {
            tone: "trouble",
            text: trouble.why === "cannot" ? t("cannot") : t(`why.${trouble.why}`),
            actions: [
              ...(FINAL.includes(trouble.why) ? [] : [{ label: t("again"), run: trouble.again }]),
              { label: t("dismiss"), run: () => setTrouble(null) },
            ],
          }
        : null;

  const foreign = guest !== locale;
  return {
    made,
    busy,
    /** What to say under the box while something is asked for, and when it did not work. */
    line,
    open,
    setOpen,
    help: (how: Helping) => void help(how),
    /** The box was emptied, sent or filled by something else. */
    clear: () => {
      setMade(null);
      setMeaning(null);
      setWaiting(null);
      setTrouble(null);
    },
    back: () => {
      if (!made) return;
      p.put(made.was, made.wasTouched);
      setMade(null);
      p.box.current?.focus({ preventScroll: true });
    },
    /** Null when the text is in the guest's language already, or nothing here can translate. */
    translateTo:
      translatable && (text.trim() === "" ? foreign : own !== guest)
        ? languageName(guest, locale)
        : null,
    meaning: meaning?.of === text ? meaning.text : null,
    askMeaning:
      made !== null && made.original === null && foreign && translatable && own === guest
        ? () => void askMeaning()
        : null,
  };
}
