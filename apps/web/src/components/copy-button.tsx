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
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  if (state === "by_hand")
    return (
      <CopyField
        label={label}
        value={value}
        copy={label}
        copied={copied}
        {...(testId ? { testId } : {})}
      />
    );
  return (
    <Button
      variant="secondary"
      data-testid={testId}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
        } catch {
          return setState("by_hand");
        }
        setState("done");
        announce(copied);
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setState("idle"), 2_000);
      }}
    >
      {state === "done" ? copied : label}
    </Button>
  );
}
