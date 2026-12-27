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
  const [done, setDone] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const timer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
    },
    [],
  );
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
          type="button"
          variant="secondary"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(value);
              setDone(true);
              announce(copied);
              if (timer.current) window.clearTimeout(timer.current);
              timer.current = window.setTimeout(() => setDone(false), 2000);
            } catch {
              // no clipboard here: selected, so that the keyboard can copy it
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
