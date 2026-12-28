"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "@/components/ui";

/**
 * A letter exactly as a mailbox draws it: its own page in a frame that runs no script. The frame
 * is as tall as the letter, so there is one scrollbar, and its links go nowhere: it is a picture
 * of a mail, not the mail.
 */
export function LetterFrame({
  html,
  title,
  phone,
  testId,
}: {
  html: string;
  title: string;
  phone: boolean;
  testId?: string;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(720);
  useEffect(() => {
    const doc = frame.current?.contentDocument;
    if (!doc) return;
    // written in place, not through `srcDoc`: a new page for every letter typed would flicker
    doc.open();
    doc.write(html);
    doc.close();
    const fit = () => setHeight(Math.ceil(doc.body.getBoundingClientRect().height));
    const watch = new ResizeObserver(fit);
    watch.observe(doc.body);
    return () => watch.disconnect();
  }, [html, phone]);
  return (
    <div
      className={cn("mx-auto w-full transition-[max-width]", phone ? "max-w-97.5" : "max-w-180")}
    >
      <iframe
        ref={frame}
        title={title}
        sandbox="allow-same-origin"
        tabIndex={-1}
        style={{ height }}
        className="pointer-events-none block w-full border-0"
        data-testid={testId}
      />
    </div>
  );
}
