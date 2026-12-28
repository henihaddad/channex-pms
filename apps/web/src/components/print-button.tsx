"use client";

import type { ReactNode } from "react";
import { Button } from "@/components/ui";

/** The page on paper, or as a PDF: the browser asks which. */
export function PrintButton({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <Button
      variant="secondary"
      onClick={() => window.print()}
      {...(className ? { className } : {})}
      data-testid="print"
    >
      {children}
    </Button>
  );
}
