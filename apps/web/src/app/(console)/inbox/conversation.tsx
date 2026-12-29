"use client";

import {
  useActionState,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useTransition,
  type ReactNode,
} from "react";
import { useLocale, useTranslations } from "next-intl";
import type { MessageTemplate } from "@pms/core";
import {
  Alert,
  Checkbox,
  Select,
  SubmitButton,
  Textarea,
  announce,
  cn,
  useToast,
} from "@/components/ui";
import { colon, languageName } from "@/lib/format";
import type { ReplyDesk } from "@/server/replies";
import { AnswerCards } from "./answer-cards";
import { AssistantMenu } from "./assistant-menu";
import { AssistantLine, AssistantNote, Meaning } from "./assistant-note";
import { AutoLine } from "./auto-line";
import {
  addNoteAction,
  previewTemplateAction,
  saveDraftAction,
  sendReplyFormAction,
  type ComposerState,
} from "./inbox.actions";
import { InsertMenu } from "./insert-menu";
import { keepPromises } from "./keep-promises";
import {
  composed,
  deskKey,
  inserted,
  meant,
  promises,
  wasWritten,
  willWrite,
  recommended,
  swapParagraph,
  type Promises,
} from "./reply-text";
import { ReportDialog } from "./report-dialog";
import { SendLater, type Leaving, type SendOption } from "./send-later";
import { isNight } from "./send-time";
import { ThreadScroll } from "./thread-scroll";
import { useHelp } from "./use-help";
import { WaitingReplies } from "./waiting-replies";

interface Props {
  threadId: string;
  propertyId: string;
  propertyTitle: string;
  bookingId: string | null;
  guestFirstName: string;
  providerLabel: string;
  templates: MessageTemplate[];
  provider: string;
  /** What is sent here goes out as an email. */
  byMail: boolean;
  canSend: boolean;
  desk: ReplyDesk;
  timeZone: string;
  sendOptions: readonly SendOption[];
  /** The id of the newest message: a change scrolls to it. */
  newest: string;
  /** A request waits above the messages: a phone shows that first. */
  fromTop: boolean;
  /** Colleagues writing here, right above the box. */
  presence: ReactNode;
  /** The messages, drawn on the server. */
  children: ReactNode;
}

const initial: ComposerState = {};
const SAVE_AFTER_MS = 1_200;

/** ⌘↵ / Ctrl+↵ submits the composer, as the shortcuts page says. */
const submitOnModEnter = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
    e.preventDefault();
    e.currentTarget.form?.requestSubmit();
    return true;
  }
  return false;
};

/**
 * An open conversation: the messages, what the guest asked with the answers under their last
 * message, and the reply box.
 *
 * MSG-3: two composers that share nothing but the thread id. The note form posts to addNoteAction,
 * which cannot produce a guest message; the guest form posts to sendReplyFormAction. MSG-4: the send
 * button names recipient and channel. MSG-5: each box keeps its own words, so a note can never turn
 * up in the reply. The text clears only once the send succeeded, and the button is disabled while
 * it runs.
 *
 * Spec 09 §9.2a: a conversation that waits opens with what the guest asked, the facts, and a reply
 * already written in their language. Nothing leaves before the button is pressed.
 */
export function Conversation(p: Props) {
  const t = useTranslations("replies");
  const locale = useLocale();
  const { answers } = p.desk;
  const auto = p.desk.auto.now;
  /** What goes out by itself, where anything does. */
  const automatic = composed(answers, recommended(answers));
  const [mode, setMode] = useState<"guest" | "note">(p.canSend ? "guest" : "note");
  const [choices, setChoices] = useState(() => recommended(answers));
  const [text, setText] = useState(() => p.desk.mine ?? composed(answers, recommended(answers)));
  const [note, setNote] = useState("");
  // true once the words are the person's own: from then on nothing rewrites them unasked
  const [touched, setTouched] = useState(p.desk.mine !== null);
  // words of their own since the page was opened: nothing goes out by itself meanwhile
  const [writing, setWriting] = useState(false);
  const [templateId, setTemplateId] = useState("");
  const [missing, setMissing] = useState<string[]>([]);
  const [leaving, setLeaving] = useState<Leaving | null>(null);
  const [hold, setHold] = useState(true);
  const [write, setWrite] = useState(true);
  const [inserting, setInserting] = useState(false);
  const [reporting, setReporting] = useState<number | null>(null);
  const [pending, start] = useTransition();
  const [sent, sendAction] = useActionState(sendReplyFormAction, initial);
  const [noted, noteAction] = useActionState(addNoteAction, initial);
  const [toast, show] = useToast();
  const box = useRef<HTMLTextAreaElement>(null);
  /**
   * Whether the cursor stands where the person put it. A browser starts it before the greeting, and
   * moves it to the very end when the text is replaced.
   */
  const placed = useRef(false);
  const saver = useRef<ReturnType<typeof setTimeout> | null>(null);
  const promised = useRef<Promises | null>(null);
  const noteHintId = useId();

  // the guest wrote again, or the calendar changed: new answers, but never over somebody's own words
  const [drawnFor, setDrawnFor] = useState(() => deskKey(answers));
  if (drawnFor !== deskKey(answers)) {
    setDrawnFor(deskKey(answers));
    setChoices(recommended(answers));
    if (!touched) setText(composed(answers, recommended(answers)));
  }

  const keep = useCallback(
    (body: string) => {
      setWriting(body.trim() !== "");
      if (saver.current) clearTimeout(saver.current);
      saver.current = setTimeout(() => {
        void saveDraftAction({ threadId: p.threadId, propertyId: p.propertyId, body }).catch(
          () => undefined,
        );
      }, SAVE_AFTER_MS);
    },
    [p.threadId, p.propertyId],
  );
  useEffect(
    () => () => {
      if (saver.current) clearTimeout(saver.current);
    },
    [],
  );
  const ai = useHelp({
    at: { threadId: p.threadId, propertyId: p.propertyId },
    assistant: p.desk.assistant,
    answers,
    text,
    touched,
    chosen: answers.cards.flatMap((c, i) =>
      c.options.filter((o) => o.key === choices[i]).map((o) => o.text),
    ),
    box,
    put: (body, mine) => {
      placed.current = false;
      setText(body);
      setTouched(mine);
      setTemplateId("");
      setMissing([]);
      if (mine) keep(body);
      announce(t("draftReady"));
    },
  });
  const type = (body: string) => {
    setText(body);
    setTouched(body.trim() !== "");
    if (body.trim() === "") ai.clear();
    keep(body);
  };

  const writeDown = useCallback(
    async (x: Promises) => {
      try {
        const undo = await keepPromises(
          {
            propertyId: p.propertyId,
            bookingId: p.bookingId,
            known: p.desk.settings.houseAnswers,
          },
          x,
        );
        show({
          text: wasWritten(x, t),
          action: {
            label: t("undo"),
            run: async () => {
              await undo();
              show({ text: t("undone") });
            },
          },
        });
      } catch {
        show({ text: t("notWritten"), error: true });
      }
    },
    [p.bookingId, p.propertyId, p.desk.settings.houseAnswers, show, t],
  );

  // clear the box only after the server said yes, once per send; a failed send keeps the text
  const [seen, setSeen] = useState(sent);
  if (seen !== sent) {
    setSeen(sent);
    if (sent.ok) {
      setText("");
      setTouched(false);
      setWriting(false);
      setTemplateId("");
      setMissing([]);
      setLeaving(null);
      ai.clear();
    }
  }
  const written = useRef(sent);
  useEffect(() => {
    if (written.current === sent) return;
    written.current = sent;
    const x = promised.current;
    promised.current = null;
    if (sent.ok && x) void writeDown(x);
  }, [sent, writeDown]);
  const [kept, setKept] = useState(noted);
  if (kept !== noted) {
    setKept(noted);
    if (noted.ok) setNote("");
  }

  const choose = (card: number, key: string | null) => {
    placed.current = false;
    const next = choices.map((c, i) => (i === card ? key : c));
    setChoices(next);
    setTemplateId("");
    const options = answers.cards[card]?.options ?? [];
    const words = (k: string | null | undefined) => options.find((o) => o.key === k)?.text ?? "";
    if (!touched || text.trim() === "") {
      const body = composed(answers, next);
      setText(body);
      setTouched(false);
      // another answer than the one about to go out by itself: that one waits for this person
      if (auto?.state === "goes") keep(body === automatic ? "" : body);
    } else type(swapParagraph(text, words(choices[card]), words(key), answers.closing));
  };
  const applicable = p.templates.filter(
    (x) => !x.channelScope || x.channelScope.includes(p.provider),
  );
  /** Put text in the box in place of what is there, with a way back. */
  const replaceWith = (body: string, said: string) => {
    const was = text;
    const hadWords = touched && was.trim() !== "" && was !== body;
    placed.current = false;
    setText(body);
    setTouched(false);
    ai.clear();
    // the draft lands without moving focus; say so (WCAG 4.1.3)
    announce(said);
    if (hadWords)
      show({
        text: t("replaced"),
        action: {
          label: t("undo"),
          run: () => {
            type(was);
            show(null);
          },
        },
      });
  };
  const pick = (id: string) => {
    setTemplateId(id);
    if (!id) return;
    start(async () => {
      const r = await previewTemplateAction({ templateId: id, bookingId: p.bookingId });
      if (r) {
        replaceWith(r.text, t("templateReady"));
        setMissing(r.missing);
      }
    });
  };
  const suggest = () => {
    const first = recommended(answers);
    const body = composed(answers, first);
    setChoices(first);
    setTemplateId("");
    setMissing([]);
    replaceWith(body, t("draftReady"));
    box.current?.focus({ preventScroll: true });
  };
  const insert = (passage: string) => {
    setInserting(false);
    const el = box.current;
    const at = el && placed.current ? { from: el.selectionStart, to: el.selectionEnd } : null;
    const next = inserted(text, passage, answers.closing, at);
    placed.current = true;
    type(next.text);
    requestAnimationFrame(() => {
      el?.focus({ preventScroll: true });
      el?.setSelectionRange(next.end, next.end);
    });
  };

  const x = promises(answers, choices, p.desk.settings.houseAnswers);
  const promise = willWrite(x, p.propertyTitle, t);
  const night = isNight(p.desk.localTime) && leaving === null;
  const morning = p.sendOptions.find((o) => o.preset === "morning" || o.preset === "tomorrow");
  const drafted = !touched && text.trim() !== "" && templateId === "" && answers.draft !== "";
  const chip = (active: boolean) =>
    cn(
      "inline-flex h-7 items-center rounded-full px-2.5 text-xs font-semibold transition-colors pointer-coarse:min-h-11",
      active
        ? "bg-accent text-accent-foreground"
        : "border border-border-control text-muted hover:text-foreground",
    );
  const report = reporting === null ? null : answers.cards[reporting];
  const fixed = p.desk.fixed;
  const fixedIssue = p.desk.issues.find((i) => i.id === fixed?.id);
  return (
    <>
      {toast}
      <ThreadScroll newest={p.newest} fromTop={p.fromTop}>
        {/* alone in a fragment: server children that stream in later would ask for a key */}
        <>{p.children}</>
        <WaitingReplies
          waiting={p.desk.waiting}
          threadId={p.threadId}
          propertyId={p.propertyId}
          guestFirstName={p.guestFirstName}
          timeZone={p.timeZone}
          onBack={(body) => {
            setMode("guest");
            type(body);
            box.current?.focus({ preventScroll: true });
          }}
          onGone={() => show({ text: t("later.gone"), error: true })}
        />
        {answers.cards.length > 0 ? (
          <AnswerCards
            answers={answers}
            choices={choices}
            onChoose={choose}
            onReport={(c) => setReporting(answers.cards.indexOf(c))}
            reported={p.desk.issues.some((i) => i.state !== "closed")}
            propertyId={p.propertyId}
            bookingId={p.bookingId}
          />
        ) : null}
        {fixed && fixedIssue && answers.cards.length === 0 ? (
          <div
            className="flex flex-wrap items-center gap-3 rounded-2xl bg-success-soft px-3.5 py-2.5 text-[13px] text-success-soft-foreground"
            data-testid="repair-fixed"
          >
            <span className="min-w-0 flex-1">
              {t("fixed.text", { name: p.guestFirstName, what: fixedIssue.category })}
            </span>
            <button
              type="button"
              className="rounded-full bg-surface px-3 py-1.5 text-xs font-semibold text-foreground hover:bg-default pointer-coarse:min-h-11"
              onClick={() => {
                setMode("guest");
                replaceWith(`${answers.greeting}\n\n${fixed.text}`, t("draftReady"));
                box.current?.focus({ preventScroll: true });
              }}
            >
              {t("fixed.write")}
            </button>
          </div>
        ) : null}
      </ThreadScroll>
      {report?.ask.problem ? (
        <ReportDialog
          open
          onClose={() => setReporting(null)}
          onDone={() => {
            setReporting(null);
            show({ text: t("report.done") });
          }}
          threadId={p.threadId}
          propertyId={p.propertyId}
          problem={report.ask.problem}
          quote={report.ask.quote}
        />
      ) : null}
      <div
        className="flex flex-col gap-2.5 border-t border-default px-4 pt-3 pb-4 lg:px-5"
        data-testid="composer"
        data-mode={mode}
      >
        {p.presence}
        {/* the menus open above this row and never wider than it, so no edge of the pane cuts them */}
        <div className="relative flex flex-wrap items-center gap-2">
          {p.canSend ? (
            <button
              type="button"
              className={chip(mode === "guest")}
              onClick={() => setMode("guest")}
              aria-pressed={mode === "guest"}
              data-testid="mode-guest"
            >
              {t("replyMode")}
            </button>
          ) : null}
          <button
            type="button"
            className={chip(mode === "note")}
            onClick={() => setMode("note")}
            aria-pressed={mode === "note"}
            data-testid="mode-note"
          >
            {t("noteMode")}
          </button>
          {mode === "guest" ? (
            <>
              <span className="basis-full sm:ms-auto sm:basis-auto" />
              <AssistantMenu
                assistant={p.desk.assistant}
                hasText={text.trim() !== ""}
                ownWords={touched && ai.made === null}
                translateTo={ai.translateTo}
                busy={ai.busy === "meaning" ? null : ai.busy}
                open={ai.open}
                onOpen={() => ai.setOpen(true)}
                onClose={() => ai.setOpen(false)}
                onHelp={ai.help}
              />
              {p.desk.inserts.length > 0 ? (
                <InsertMenu
                  items={p.desk.inserts}
                  open={inserting}
                  onOpen={() => setInserting(true)}
                  onPick={insert}
                  onClose={() => {
                    setInserting(false);
                    box.current?.focus({ preventScroll: true });
                  }}
                />
              ) : null}
              <Select
                aria-label={t("template")}
                value={templateId}
                onChange={(v) => pick(v)}
                size="sm"
                testId="template-select"
                className="min-w-0 flex-1 basis-24 sm:max-w-40 [&_select]:h-7 [&_select]:rounded-full [&_select]:text-xs pointer-coarse:[&_select]:min-h-11"
              >
                <option value="">{t("template")}…</option>
                {applicable.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name} ({x.locale})
                  </option>
                ))}
              </Select>
            </>
          ) : null}
        </div>
        {auto ? (
          <AutoLine
            now={auto}
            here={mode === "guest" && text === automatic}
            writing={writing || (auto.state === "goes" && auto.writing)}
            threadId={p.threadId}
            propertyId={p.propertyId}
            show={show}
          />
        ) : null}
        {mode === "guest" ? (
          <form
            action={sendAction}
            onSubmit={() => {
              if (saver.current) clearTimeout(saver.current);
              promised.current = write && promise !== "" ? x : null;
            }}
            className="flex flex-col gap-2.5"
            data-testid="guest-composer"
          >
            <input type="hidden" name="threadId" value={p.threadId} />
            <input type="hidden" name="propertyId" value={p.propertyId} />
            <input type="hidden" name="templateId" value={templateId} />
            <input type="hidden" name="preset" value={leaving?.preset ?? ""} />
            <input type="hidden" name="until" value={leaving?.until ?? ""} />
            <input type="hidden" name="hold" value={hold ? "1" : "0"} />
            <input
              type="hidden"
              name="asks"
              value={
                templateId === ""
                  ? answers.cards.flatMap((c, i) => (choices[i] ? [c.ask.kind] : [])).join(",")
                  : ""
              }
            />
            <input type="hidden" name="by" value={ai.made?.by === "model" ? "model" : ""} />
            <input type="hidden" name="original" value={ai.made?.original ?? ""} />
            {pending ? (
              <p className="text-xs text-muted" role="status">
                {t("previewing")}
              </p>
            ) : null}
            {missing.length ? (
              <p className="text-xs text-danger" data-testid="missing-vars">
                {t("missing")}
                {colon(locale)}
                {missing.join(", ")}
              </p>
            ) : null}
            <Textarea
              ref={box}
              name="body"
              value={text}
              // empty: the placeholder is in the reader's language, so the page's direction holds
              dir={text === "" ? undefined : "auto"}
              onChange={(e) => type(e.target.value)}
              onPointerDown={() => (placed.current = true)}
              onKeyDown={(e) => {
                if (submitOnModEnter(e)) return;
                if (e.key !== "Tab" && e.key !== "Shift") placed.current = true;
                const at = e.currentTarget.selectionStart;
                // "/" where a line starts opens the guide; anywhere else it is a slash
                if (
                  e.key === "/" &&
                  p.desk.inserts.length > 0 &&
                  (at === 0 || text[at - 1] === "\n")
                ) {
                  e.preventDefault();
                  setInserting(true);
                }
              }}
              rows={4}
              required
              aria-label={t("replyMode")}
              data-testid="guest-body"
              className="field-sizing-content max-h-72 min-h-26 lg:max-h-52"
              placeholder={t("writeTo", { name: p.guestFirstName })}
            />
            {ai.line ? (
              <AssistantLine {...ai.line} />
            ) : ai.made && text.trim() !== "" ? (
              <AssistantNote
                made={ai.made}
                text={text}
                model={p.desk.assistant.name}
                onBack={ai.back}
              />
            ) : null}
            {drafted ? (
              <Meaning text={meant(answers, choices)} onAsk={null} />
            ) : ai.busy === null ? (
              <Meaning text={ai.meaning} onAsk={ai.askMeaning} />
            ) : null}
            {promise !== "" && templateId === "" ? (
              <Checkbox
                checked={write}
                onChange={setWrite}
                className="items-start text-[13px]"
                testId="write-down"
              >
                <span>{promise}</span>
              </Checkbox>
            ) : null}
            {sent.error ? <Alert data-testid="send-error">{sent.error}</Alert> : null}
            {sent.ok && sent.later ? (
              <p className="sr-only" role="status">
                {t("later.saved")}
              </p>
            ) : null}
            {leaving ? (
              <div
                className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-xl bg-selected px-3 py-2 text-[13px]"
                data-testid="leaving"
              >
                <span className="font-semibold">{t("later.leaves", { when: leaving.label })}</span>
                <Checkbox checked={hold} onChange={setHold} className="text-[13px]">
                  {t("later.hold", { name: p.guestFirstName })}
                </Checkbox>
                <button
                  type="button"
                  onClick={() => setLeaving(null)}
                  className="ms-auto text-xs font-semibold underline pointer-coarse:min-h-11"
                >
                  {t("later.now")}
                </button>
              </div>
            ) : null}
            {night && morning && text.trim() !== "" ? (
              <p className="text-xs text-muted" data-testid="night-hint">
                {t("later.night", { time: p.desk.localTime })}{" "}
                <button
                  type="button"
                  className="font-semibold text-foreground underline"
                  onClick={() => setLeaving({ ...morning, until: "" })}
                >
                  {t("later.wait", { when: morning.label })}
                </button>
              </p>
            ) : null}
            <div className="flex flex-wrap items-center justify-end gap-2">
              {drafted ? (
                <p
                  className="min-w-40 flex-1 text-xs leading-snug text-muted"
                  data-testid="reply-draft"
                >
                  {answers.guideLocale
                    ? t("draftForeignGuide", {
                        language: languageName(answers.language, locale),
                        guide: languageName(answers.guideLocale, locale),
                      })
                    : t("draftNote", { language: languageName(answers.language, locale) })}
                </p>
              ) : answers.draft !== "" ? (
                <button
                  type="button"
                  onClick={suggest}
                  className="me-auto inline-flex h-7 items-center rounded-full border border-accent px-2.5 text-xs font-semibold text-accent hover:bg-accent-soft/50 pointer-coarse:min-h-11"
                  data-testid="suggest-reply"
                >
                  {t("suggest")}
                </button>
              ) : null}
              <SendLater options={p.sendOptions} zone={p.timeZone} onPick={setLeaving} />
              <SubmitButton pendingLabel={t("sending")} testId="send-guest">
                {t(leaving ? "scheduleVia" : "sendToVia", {
                  name: p.guestFirstName,
                  channel: p.providerLabel,
                  mail: p.byMail ? "yes" : "no",
                })}
              </SubmitButton>
            </div>
          </form>
        ) : (
          <form
            action={noteAction}
            className="flex flex-col gap-2.5 rounded-xl bg-warning-soft p-3"
            data-testid="note-composer"
          >
            <input type="hidden" name="threadId" value={p.threadId} />
            <input type="hidden" name="propertyId" value={p.propertyId} />
            <p id={noteHintId} className="text-xs text-warning-soft-foreground">
              {t("noteHint")}
            </p>
            <Textarea
              name="body"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              onKeyDown={submitOnModEnter}
              rows={3}
              required
              dir={note === "" ? undefined : "auto"}
              aria-label={t("noteMode")}
              aria-describedby={noteHintId}
              data-testid="note-body"
            />
            {noted.error ? <Alert>{noted.error}</Alert> : null}
            <div className="flex justify-end">
              <SubmitButton variant="secondary" pendingLabel={t("savingNote")} testId="save-note">
                {t("saveNote")}
              </SubmitButton>
            </div>
          </form>
        )}
      </div>
    </>
  );
}
