"use client";

import { useActionState, useEffect, useId, useRef, useState, useTransition } from "react";
import type { MessageTemplate, ReplyDraft, ReplyPhrases } from "@pms/core";
import { AutopilotIcon } from "@/components/autopilot-bubbles";
import Link from "@/components/link";
import { Alert, Button, Select, SubmitButton, Textarea, announce, cn } from "@/components/ui";
import {
  addNoteAction,
  previewTemplateAction,
  sendReplyFormAction,
  suggestReplyAction,
  type ComposerState,
} from "./inbox.actions";

interface Props {
  threadId: string;
  propertyId: string;
  bookingId: string | null;
  guestFirstName: string;
  providerLabel: string;
  guestLanguage: string | null;
  templates: Array<MessageTemplate & { warnings: string[] }>;
  provider: string;
  canSend: boolean;
  /** Glue text for a drafted reply, already localised (spec 09 §9.3). */
  replyPhrases: ReplyPhrases;
  /** True when the thread has something from the guest to answer. */
  canSuggest: boolean;
  /** What the autopilot left for a person (spec 09 §9.11, AP-5): a draft, a part of one, or a reason. */
  autopilot: AutopilotOffer | null;
  /** A letter another page prepared (spec 08 §8.11a): in the box, for a person to read and send. */
  letter: { text: string; note: string } | null;
  labels: {
    replyMode: string;
    noteMode: string;
    /** "Send to Ana via Booking.com", already filled in. */
    sendButton: string;
    sending: string;
    placeholder: string;
    saveNote: string;
    savingNote: string;
    template: string;
    preview: string;
    noteHint: string;
    missing: string;
    /** Why "{{access.code}}" is still in the text: it waits for the online check-in. */
    waits: string;
    switchConfirm: string;
    suggest: string;
    suggesting: string;
    draftedFromGuide: string;
    draftedByModel: string;
    draftReady: string;
    warnSensitive: string;
    warnUnanswered: string;
    warnUnrecognised: string;
    guideLink: string;
    draftNote: string;
  };
}

export interface AutopilotOffer {
  decisionId: string;
  /** "Left to you" or "A draft is ready below". */
  title: string;
  /** Why it did not send this itself, or what the draft was made from. */
  lines: string[];
  body: string | null;
  /** `null` fills the box straight away; a label waits for a click, because it is only part of an answer. */
  useLabel: string | null;
  /** Where the missing answer is written down. */
  link: { href: string; label: string } | null;
}

const initial: ComposerState = {};

/** ⌘↵ / Ctrl+↵ submits the composer, as the shortcuts page says. */
const submitOnModEnter = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
    e.preventDefault();
    e.currentTarget.form?.requestSubmit();
  }
};

/**
 * MSG-3: two composers that share nothing but the thread id. The note form posts
 * to addNoteAction, which cannot produce a guest message; the guest form posts to
 * sendReplyFormAction. MSG-4: the send button names recipient and channel. MSG-5:
 * switching with text present asks first and keeps the text. The text clears only once
 * the send succeeded, and the button is disabled while it runs (no double send).
 */
export function Composer(p: Props) {
  const [mode, setMode] = useState<"guest" | "note">(p.canSend ? "guest" : "note");
  const [text, setText] = useState("");
  const [templateId, setTemplateId] = useState("");
  const [missing, setMissing] = useState<string[]>([]);
  const [waits, setWaits] = useState(false);
  const [draft, setDraft] = useState<ReplyDraft | null>(null);
  /** The autopilot's draft in the box, and the last one offered: each fills the box once. */
  const [draftOf, setDraftOf] = useState("");
  const [offered, setOffered] = useState("");
  const [lettered, setLettered] = useState("");
  const [isLetter, setIsLetter] = useState(false);
  const [pending, start] = useTransition();
  const [suggesting, startSuggest] = useTransition();
  const [sent, sendAction] = useActionState(sendReplyFormAction, initial);
  const [noted, noteAction] = useActionState(addNoteAction, initial);
  const noteHintId = useId();

  // somebody came here to send this letter; the autopilot's draft can wait for the next look
  const offer = p.letter ? null : p.autopilot;
  const useOffer = () => {
    if (!offer?.body) return;
    setText(offer.body);
    setDraftOf(offer.decisionId);
    setTemplateId("");
    setMissing([]);
    setWaits(false);
    setDraft(null);
  };
  if (p.letter && lettered !== p.letter.text) {
    setLettered(p.letter.text);
    if (text === "") {
      setText(p.letter.text);
      setIsLetter(true);
    }
  }
  // they came here for the letter, and the box is at the foot of the conversation
  const box = useRef<HTMLFormElement>(null);
  const hasLetter = p.letter !== null;
  useEffect(() => {
    if (hasLetter) box.current?.scrollIntoView({ block: "center" });
  }, [hasLetter]);
  // never over something a person has typed
  if (offer?.body && offer.useLabel === null && offered !== offer.decisionId) {
    setOffered(offer.decisionId);
    if (text === "") {
      setText(offer.body);
      setDraftOf(offer.decisionId);
    }
  }

  // clear the box only after the server said yes; a failed send keeps the text
  useEffect(() => {
    if (!sent.ok) return;
    const h = setTimeout(() => {
      setText("");
      setTemplateId("");
      setMissing([]);
      setWaits(false);
      setDraft(null);
      setDraftOf("");
      setIsLetter(false);
      // sent once: loading the page again does not put the letter back into the box
      const url = new URL(window.location.href);
      if (url.searchParams.has("offer")) {
        url.searchParams.delete("offer");
        window.history.replaceState(null, "", url);
      }
    }, 0);
    return () => clearTimeout(h);
  }, [sent]);
  useEffect(() => {
    if (!noted.ok) return;
    const h = setTimeout(() => setText(""), 0);
    return () => clearTimeout(h);
  }, [noted]);

  const switchTo = (m: "guest" | "note") => {
    if (m === mode) return;
    if (text.trim() !== "" && !window.confirm(p.labels.switchConfirm)) return;
    setMode(m);
  };
  const applicable = p.templates.filter(
    (t) => !t.channelScope || t.channelScope.includes(p.provider),
  );
  const pick = (id: string) => {
    setTemplateId(id);
    if (!id) return;
    start(async () => {
      const r = await previewTemplateAction({ templateId: id, bookingId: p.bookingId });
      if (r) {
        setText(r.text);
        setMissing(r.missing);
        setWaits(r.held);
        setDraft(null);
        setDraftOf("");
      }
    });
  };
  /** MSG-6 still holds: this only fills the box. The send button is the one that sends. */
  const suggest = () => {
    startSuggest(async () => {
      const r = await suggestReplyAction({
        threadId: p.threadId,
        propertyId: p.propertyId,
        phrases: p.replyPhrases,
      });
      if (!r) return;
      setDraft(r);
      setTemplateId("");
      setMissing([]);
      setWaits(false);
      if (r.body.trim()) {
        setText(r.body);
        setDraftOf("");
      }
      // the draft lands without moving focus; say so (WCAG 4.1.3)
      announce(
        `${r.origin === "llm" ? p.labels.draftedByModel : p.labels.draftedFromGuide} ${p.labels.draftReady}`,
      );
    });
  };
  const warningLabel: Record<string, string> = {
    sensitive_before_window: p.labels.warnSensitive,
    unanswered_question: p.labels.warnUnanswered,
    unrecognised_question: p.labels.warnUnrecognised,
  };
  const chip = (active: boolean) =>
    cn(
      "inline-flex h-7 items-center rounded-full px-2.5 text-xs font-semibold transition-colors",
      active
        ? "bg-accent text-accent-foreground"
        : "border border-border-control text-muted hover:text-foreground",
    );
  return (
    <div className="flex flex-col gap-2.5" data-testid="composer" data-mode={mode}>
      {/* one line on a phone, to swipe along: the room is for the conversation */}
      <div className="scrollbar-none flex items-center gap-2 *:shrink-0 max-lg:-mx-4 max-lg:overflow-x-auto max-lg:px-4 max-lg:py-0.5 lg:flex-wrap">
        {p.canSend ? (
          <button
            type="button"
            className={chip(mode === "guest")}
            onClick={() => switchTo("guest")}
            aria-pressed={mode === "guest"}
            data-testid="mode-guest"
          >
            {p.labels.replyMode}
          </button>
        ) : null}
        <button
          type="button"
          className={chip(mode === "note")}
          onClick={() => switchTo("note")}
          aria-pressed={mode === "note"}
          data-testid="mode-note"
        >
          {p.labels.noteMode}
        </button>
        <span className="flex-1" />
        {mode === "guest" && p.canSuggest ? (
          <button
            type="button"
            onClick={suggest}
            disabled={suggesting}
            aria-busy={suggesting || undefined}
            className="inline-flex h-7 items-center gap-1.5 rounded-full border border-accent px-2.5 text-xs font-semibold text-accent hover:bg-accent-soft/50 disabled:opacity-60"
            data-testid="suggest-reply"
          >
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6" />
            </svg>
            {suggesting ? p.labels.suggesting : p.labels.suggest}
          </button>
        ) : null}
        {mode === "guest" ? (
          <Select
            aria-label={p.labels.template}
            value={templateId}
            onChange={(v) => pick(v)}
            size="sm"
            testId="template-select"
            className="w-44 [&_select]:h-7 [&_select]:rounded-full [&_select]:text-xs"
          >
            <option value="">{p.labels.template}…</option>
            {applicable.map((t) => (
              <option key={t.id} value={t.id} title={t.warnings.join("; ")}>
                {t.name} ({t.locale})
              </option>
            ))}
          </Select>
        ) : null}
      </div>
      {mode === "guest" ? (
        <form
          ref={box}
          action={sendAction}
          className="flex flex-col gap-2.5"
          data-testid="guest-composer"
        >
          <input type="hidden" name="threadId" value={p.threadId} />
          <input type="hidden" name="propertyId" value={p.propertyId} />
          <input type="hidden" name="templateId" value={templateId} />
          <input type="hidden" name="draftOf" value={draftOf} />
          {isLetter && p.letter && text.trim() !== "" ? (
            <p
              className="rounded-xl border border-accent/30 bg-selected px-3 py-2.5 text-[13px]"
              data-testid="letter-note"
            >
              {p.letter.note}
            </p>
          ) : null}
          {offer && !draft ? (
            <OfferNote offer={offer} inBox={draftOf === offer.decisionId} onUse={useOffer} />
          ) : null}
          {pending ? (
            <p className="text-xs text-muted" role="status">
              {p.labels.preview}
            </p>
          ) : null}
          {missing.length ? (
            <p className="text-xs text-danger" data-testid="missing-vars">
              {p.labels.missing}: {missing.join(", ")}
            </p>
          ) : null}
          {waits ? (
            <p
              className="rounded-xl bg-warning-soft px-3 py-2 text-xs text-warning-soft-foreground"
              role="status"
              data-testid="text-waits"
            >
              {p.labels.waits}
            </p>
          ) : null}
          {draft ? (
            <div
              className="rounded-xl border border-accent/30 bg-selected px-3 py-2.5 text-xs text-accent-soft-foreground"
              data-testid="reply-draft"
              data-origin={draft.origin}
            >
              <p>
                <strong>
                  {draft.origin === "llm" ? p.labels.draftedByModel : p.labels.draftedFromGuide}
                  {draft.sources.length > 0 ? ` · ${draft.sources.join(", ")}.` : ""}
                </strong>{" "}
                {p.labels.draftNote}
              </p>
              {draft.warnings.map((w) => (
                <p
                  key={w}
                  className="mt-1 text-warning-soft-foreground"
                  data-testid={`draft-warning-${w}`}
                >
                  {warningLabel[w] ?? w}
                  {w === "unanswered_question" ? (
                    <>
                      {" "}
                      <a
                        href={`/properties/${p.propertyId}/guide`}
                        className="underline"
                        data-testid="draft-guide-link"
                      >
                        {p.labels.guideLink}
                      </a>
                    </>
                  ) : null}
                </p>
              ))}
            </div>
          ) : null}
          <Textarea
            name="body"
            // the language of the answer, once there is one
            dir={text ? "auto" : undefined}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={submitOnModEnter}
            rows={isLetter ? 9 : 4}
            // small on a phone until somebody writes in it
            className={
              isLetter
                ? undefined
                : "max-lg:not-focus:placeholder-shown:h-12 max-lg:not-focus:placeholder-shown:min-h-0"
            }
            required
            aria-label={p.labels.replyMode}
            data-testid="guest-body"
            placeholder={p.labels.placeholder}
          />
          {sent.error ? <Alert data-testid="send-error">{sent.error}</Alert> : null}
          <div className="flex justify-end">
            <SubmitButton size="lg" pendingLabel={p.labels.sending} testId="send-guest">
              {p.labels.sendButton}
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
            {p.labels.noteHint}
          </p>
          <Textarea
            name="body"
            // the language of the answer, once there is one
            dir={text ? "auto" : undefined}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={submitOnModEnter}
            rows={3}
            required
            aria-label={p.labels.noteMode}
            aria-describedby={noteHintId}
            data-testid="note-body"
          />
          {noted.error ? <Alert>{noted.error}</Alert> : null}
          <div className="flex justify-end">
            <SubmitButton variant="secondary" pendingLabel={p.labels.savingNote} testId="save-note">
              {p.labels.saveNote}
            </SubmitButton>
          </div>
        </form>
      )}
    </div>
  );
}

/** Why this message is still here, in one line, and what the autopilot has ready for it. */
function OfferNote({
  offer,
  inBox,
  onUse,
}: {
  offer: AutopilotOffer;
  inBox: boolean;
  onUse: () => void;
}) {
  const ready = offer.body !== null && offer.useLabel === null;
  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border px-3 py-2.5 text-[13px]",
        ready ? "border-accent/30 bg-selected" : "border-border bg-surface-secondary",
      )}
      data-testid="autopilot-offer"
      data-ready={ready ? "1" : "0"}
    >
      <AutopilotIcon
        name={ready ? "draft" : "person"}
        size={16}
        className={ready ? "text-accent" : "text-muted"}
      />
      <p className="min-w-0 flex-1 basis-56">
        <strong className="font-semibold">{offer.title}</strong>
        {offer.lines.length > 0 ? (
          <span className="text-muted"> · {offer.lines.join(" ")}</span>
        ) : null}
        {offer.link ? (
          <>
            {" "}
            <Link href={offer.link.href} className="font-semibold text-accent hover:underline">
              {offer.link.label}
            </Link>
          </>
        ) : null}
      </p>
      {offer.body && offer.useLabel && !inBox ? (
        <Button size="sm" variant="secondary" onClick={onUse} data-testid="autopilot-use-part">
          {offer.useLabel}
        </Button>
      ) : null}
    </div>
  );
}
