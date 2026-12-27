"use client";

import { Button } from "@/components/ui";

/** The browser's own print window, which also saves a PDF. */
export function PrintButton({ label }: { label: string }) {
  return (
    <Button size="sm" onClick={() => window.print()} data-testid="print">
      {label}
    </Button>
  );
}
