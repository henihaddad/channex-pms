"use client";

import { Button } from "@/components/ui";

/** The browser's own print window, which also saves a PDF. */
export function PrintButton({
  label,
  variant = "primary",
}: {
  label: string;
  variant?: "primary" | "secondary";
}) {
  return (
    <Button variant={variant} size="sm" onClick={() => window.print()} data-testid="print">
      {label}
    </Button>
  );
}
