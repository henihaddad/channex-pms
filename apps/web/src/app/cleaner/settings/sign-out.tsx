"use client";

import type { ReactNode } from "react";
import { logoutAction } from "@/app/(auth)/auth.actions";
import { forgetDays } from "../kept";

/** Signing out on the phone: the door codes of the last days go with it. */
export function SignOut({ className, children }: { className: string; children: ReactNode }) {
  return (
    <form action={logoutAction} onSubmit={forgetDays}>
      <button type="submit" className={className} data-testid="sign-out">
        {children}
      </button>
    </form>
  );
}
