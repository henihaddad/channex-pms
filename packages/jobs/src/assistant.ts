import {
  doorCodesText,
  guideForGuest,
  hasLeft,
  pickGuide,
  stayLines,
  type Clock,
  type Crypto,
  type DraftFacts,
  type Known,
} from "@pms/core";
import {
  DrizzleAssistantRepository,
  DrizzleGuideRepository,
  DrizzleMessagingRepository,
  type ThreadDetail,
  type Tx,
} from "@pms/db";
import { isOff } from "./access.js";
import { answersFor, waitingMessages, wayInOf } from "./answers.js";

/** What a model writes from, still with its private details: `writeDraft` hides them (spec 09 §9.3a). */
export interface DraftMaterial {
  facts: DraftFacts;
  known: Known;
  /** The guest's own language, also one we have no sentences for. */
  language: string;
  /** They wrote in it; otherwise it is the booking's, and their message may say better. */
  sure: boolean;
}

/**
 * Everything one message to a guest may be made of. The same sources as the answers under a
 * conversation (`answersFor`), so a model can say no more than the calendar, the booking, the
 * published guide and the person at the keyboard already did.
 */
export async function draftMaterial(
  deps: { tx: Tx; orgId: string; crypto: Crypto; clock: Clock },
  detail: ThreadDetail,
  /** The answers chosen under the conversation, and whatever the person typed as notes. */
  decided: readonly string[],
): Promise<DraftMaterial> {
  const { tx, orgId, crypto, clock } = deps;
  const answers = await answersFor(deps, detail);
  const repo = new DrizzleMessagingRepository(tx, orgId, crypto);
  const known = await new DrizzleAssistantRepository(tx, orgId, crypto).known(
    detail.propertyId,
    detail.booking?.id ?? null,
  );
  const guides = await new DrizzleGuideRepository(tx, orgId).forProperty(detail.propertyId);
  const guide = pickGuide(
    guides.filter((g) => g.published),
    answers.unwritten ?? answers.language,
  );
  const language = answers.unwritten ?? answers.language;
  // GUIDE-2: what the guest portal still holds back is not in a draft either
  const { access, guideOpen } = await wayInOf(deps, detail, language);
  const sections = isOff(access) ? [] : guideForGuest(guide, { accessOpen: guideOpen });
  const wayIn =
    access.state === "revealed"
      ? [
          access.codes.length > 0 ? `Code: ${doorCodesText(access.codes, language)}` : "",
          access.note ?? "",
        ].filter(Boolean)
      : [];
  const { houseAnswers } = await repo.inboxSettings(detail.propertyId);
  const first = detail.guestName.trim().split(/\s+/)[0] ?? "";
  const ours = detail.messages.filter(
    (m) => m.kind === "guest_message" && m.direction === "outbound" && hasLeft(m),
  );
  const waiting = waitingMessages(detail.messages);
  return {
    language,
    sure: answers.read.language !== null || detail.triage?.language != null,
    known: { ...known, names: [detail.guestName, ...known.names] },
    facts: {
      guest: waiting.map((m) => m.body).filter((said) => said.trim() !== ""),
      unseen: waiting.some((m) => m.attachments.length > 0),
      // "Guest", as a channel calls some, and a phone number are not names to be greeted by
      guestName: /^\p{L}[\p{L}'’-]*$/u.test(first) && first !== "Guest" ? first : null,
      before: ours.at(-1)?.body ?? null,
      decided: decided.map((d) => d.trim()).filter(Boolean),
      guide: [
        ...(wayIn.length > 0 ? [{ kind: "how this guest gets in", text: wayIn.join("\n") }] : []),
        ...sections.map((s) => ({
          kind: s.heading ?? s.kind.replace(/_/gu, " "),
          text: [...Object.entries(s.fields).map(([k, v]) => `${k}: ${v}`), s.body]
            .filter(Boolean)
            .join("\n"),
        })),
      ],
      stay: answers.stay
        ? stayLines(answers.stay, {
            today: clock.today(detail.timezone).toString(),
            currency: answers.currency,
            house: houseAnswers,
          })
        : [`Today is ${clock.today(detail.timezone).toString()}. There is no booking yet.`],
      propertyName: detail.propertyTitle,
    },
  };
}
