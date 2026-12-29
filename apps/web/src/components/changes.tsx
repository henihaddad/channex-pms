"use client";

import { createContext, use, type ReactNode } from "react";
import { useChange } from "@/components/use-change";

type Changing = Pick<ReturnType<typeof useChange>, "busy" | "change">;
const ChangesContext = createContext<Changing | null>(null);

/**
 * One place for every change of a page. What was done is said here, with its undo, and stays
 * although the part that offered the change is gone from the page a moment later.
 */
export function Changes({ children }: { children: ReactNode }) {
  const { toast, busy, change } = useChange();
  return (
    <ChangesContext value={{ busy, change }}>
      {children}
      {toast}
    </ChangesContext>
  );
}

/** For whatever stands inside `Changes`. */
export const useChanges = (): Changing => use(ChangesContext)!;
