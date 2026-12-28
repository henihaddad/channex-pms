"use client";

import { useEffect, useRef, useState } from "react";
import { announce, Button } from "@/components/ui";
import { CopyField } from "./copy-field";

/** Copies something without showing it; where the browser has no clipboard, it shows it to be copied by hand. */
export function CopyButton({
  value,
  label,
  copied,
  testId,
}: {
  value: string;
  label: string;
  copied: string;
  testId?: string;
}) {
  const [state, setState] = useState<"idle" | "done" | "by_hand">("idle");
  const timer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
    },
    [],
  );
  if (state === "by_hand")
    return <CopyField label={label} value={value} copy={label} copied={copied} testId={testId} />;
  return (
    <Button
      type="button"
      variant="secondary"
      size="sm"
      data-testid={testId}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setState("done");
          announce(copied);
          if (timer.current) window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => setState("idle"), 2000);
        } catch {
          setState("by_hand");
        }
      }}
    >
      {state === "done" ? copied : label}
    </Button>
  );
}
