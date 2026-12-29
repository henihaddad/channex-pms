"use client";

import { useEffect } from "react";

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
type Touched = Map<EventTarget, { value: string; checked: boolean }>;

declare global {
  interface Window {
    /** Fields somebody changed before the page was awake, and how to stop noting them. */
    earlyTyping?: { touched: Touched; stop: () => void };
  }
}

const NOTE_THEM = `(()=>{const m=new Map(),n=({target:t})=>"value" in t&&m.set(t,{value:t.value,checked:t.checked});
document.addEventListener("input",n,true);
window.earlyTyping={touched:m,stop:()=>document.removeEventListener("input",n,true)}})()`;

/**
 * A page can be typed into before its scripts have arrived, on a slow phone for some seconds. A
 * field whose text React keeps goes back to what the server sent when they do: a date that was
 * picked is gone without a word. This notes every early change and hands it to the page once it
 * is awake, as if it had just been made.
 */
export function EarlyTyping() {
  useEffect(() => {
    const early = window.earlyTyping;
    if (!early) return;
    early.stop();
    delete window.earlyTyping;
    for (const [target, was] of early.touched) giveBack(target as Field, was);
  }, []);
  return (
    <script
      // only the script in the page the server sent is of use; one that React writes later, after an
      // error took the whole page down, would not run, and React warns about it unless it is data
      type={typeof window === "undefined" ? undefined : "application/json"}
      suppressHydrationWarning
      dangerouslySetInnerHTML={{ __html: NOTE_THEM }}
    />
  );
}

function giveBack(field: Field, was: { value: string; checked: boolean }): void {
  if (!field.isConnected) return;
  const tell = (event: string) => field.dispatchEvent(new Event(event, { bubbles: true }));
  if (field.type === "checkbox" || field.type === "radio") {
    if ((field as HTMLInputElement).checked !== was.checked) field.click();
    return;
  }
  // the chosen files are still there, and nobody but the person can put them there
  if (field.type === "file") {
    tell("change");
    return;
  }
  // React only tells the page of a change when the text differs from what it last saw there
  (field as { _valueTracker?: { setValue: (v: string) => void } })._valueTracker?.setValue(
    `${was.value} `,
  );
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set?.call(
    field,
    was.value,
  );
  tell(field instanceof HTMLSelectElement ? "change" : "input");
}
