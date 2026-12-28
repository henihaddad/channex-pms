"use client";

import { useEffect, useRef, useState } from "react";
import type { DraftInput, GuestLook, Whose } from "@/server/automatic";
import { lookAtDraftAction } from "./automation.actions";

/** Long enough to finish a word, short enough to feel like one is watching. */
const AFTER_TYPING_MS = 450;

/** The draft as one guest reads it, a moment after every change. */
export function useGuestLook(id: string | null, draft: DraftInput, first: GuestLook | null) {
  const [look, setLook] = useState(first);
  const [whose, setWhose] = useState<Whose>({
    guest: first?.bookingId ?? null,
    place: first && !first.bookingId ? first.propertyId : null,
  });
  // the name is nobody's business but ours: it changes nothing a guest reads
  const wanted = JSON.stringify([{ ...draft, name: "" }, whose]);
  const shown = useRef(wanted);
  useEffect(() => {
    if (wanted === shown.current) return;
    let late = false;
    const timer = setTimeout(() => {
      const [written, who] = JSON.parse(wanted) as [DraftInput, Whose];
      lookAtDraftAction({ id, draft: written, whose: who }).then(
        (now) => {
          if (late) return;
          shown.current = wanted;
          setLook(now);
        },
        // no answer: what stands there stays, and the next change asks again
        () => undefined,
      );
    }, AFTER_TYPING_MS);
    return () => {
      late = true;
      clearTimeout(timer);
    };
  }, [id, wanted]);
  return { look, whose, setWhose };
}
