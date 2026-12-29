"use client";

import { useEffect, useId, useRef, useState } from "react";
import { announce, Button, Input, Label } from "@/components/ui";

/** An address somebody takes somewhere else: readable, selectable, and copied with one press. */
export function CopyField({
  label,
  value,
  copy,
  copied,
  testId,
}: {
  label: string;
  value: string;
  copy: string;
  copied: string;
  testId?: string;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(false), 2_000);
    return () => clearTimeout(timer);
  }, [done]);
  return (
    <div className="flex w-full flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex items-center gap-2">
        <Input
          id={id}
          ref={input}
          readOnly
          dir="ltr"
          value={value}
          onFocus={(e) => e.currentTarget.select()}
          className="min-w-0 flex-1 font-mono text-xs"
          data-testid={testId}
        />
        <Button
          variant="secondary"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(value);
              setDone(true);
              announce(copied);
            } catch {
              // a browser that lets nobody write to the clipboard: selected, for the keyboard to copy
              input.current?.select();
            }
          }}
        >
          {done ? copied : copy}
        </Button>
      </div>
    </div>
  );
}
