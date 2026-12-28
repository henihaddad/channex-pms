/** One message of a conversation, as far as answering it goes. */
export interface Said {
  kind: "guest_message" | "note";
  direction: "inbound" | "outbound" | null;
  body: string;
}

/**
 * What the guest said last, in words. A photo by itself asks nothing: what they wrote just before
 * it does, unless we answered that already.
 */
export function lastQuestion(messages: readonly Said[]): string | null {
  let photo = false;
  for (const m of [...messages].reverse()) {
    if (m.kind !== "guest_message") continue;
    if (m.direction === "inbound" && m.body.trim() !== "") return m.body;
    if (m.direction === "inbound") photo = true;
    else if (photo) return null;
  }
  return null;
}
