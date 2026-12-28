"use client";

import { useState } from "react";
import { announce, Button } from "@/components/ui";

/** The letter for a guest only another site can reach: read here, sent there. */
export function CopyLetter({ text, copy, copied }: { text: string; copy: string; copied: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="flex flex-col items-start gap-2">
      <p
        className="w-full rounded-control bg-default p-4 text-sm leading-relaxed whitespace-pre-line"
        dir="auto"
        data-testid="letter"
      >
        {text}
      </p>
      <Button
        size="sm"
        variant="secondary"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            setDone(true);
            announce(copied);
          } catch {
            setDone(false);
          }
        }}
      >
        {done ? copied : copy}
      </Button>
    </div>
  );
}
