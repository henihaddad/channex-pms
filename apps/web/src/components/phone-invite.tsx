"use client";

import { useEffect, useState } from "react";
import { Button, LinkButton } from "@/components/ui";
import { phoneState } from "@/lib/phone-browser";

const ASKED = "pms.phone.asked";
const AGAIN_AFTER = 30 * 86_400_000;
const askedLately = (): boolean => {
  try {
    return Date.now() - Number(localStorage.getItem(ASKED) ?? 0) < AGAIN_AFTER;
  } catch {
    // it could not be remembered: better not at all than every time
    return true;
  }
};
const remember = () => {
  try {
    localStorage.setItem(ASKED, String(Date.now()));
  } catch {
    // no storage
  }
};

/**
 * On a phone that does not ring yet, Today says once a month that it could (spec 09 §9.13). It
 * lies over the page instead of moving it, and one touch puts it away.
 */
export function PhoneInvite({
  who,
  words,
}: {
  who: string;
  words: { title: string; line: string; go: string; later: string };
}) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!window.matchMedia("(pointer: coarse) and (max-width: 1023px)").matches || askedLately())
      return;
    let here = true;
    void phoneState(who).then((state) => {
      if (here && (state === "off" || state === "install")) setShown(true);
    });
    return () => {
      here = false;
    };
  }, [who]);
  if (!shown) return null;
  return (
    <aside
      aria-labelledby="phone-invite"
      className="fixed inset-x-3 bottom-[calc(env(safe-area-inset-bottom)+4.25rem)] z-30 flex flex-col gap-3 rounded-card border border-border bg-surface p-4 shadow-float lg:hidden"
      data-testid="phone-invite"
    >
      <div>
        <p id="phone-invite" className="font-bold">
          {words.title}
        </p>
        <p className="mt-0.5 text-sm leading-relaxed text-muted">{words.line}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <LinkButton
          href="/phone"
          variant="primary"
          onClick={remember}
          data-testid="phone-invite-go"
        >
          {words.go}
        </LinkButton>
        <Button
          variant="tertiary"
          onClick={() => {
            remember();
            setShown(false);
          }}
          data-testid="phone-invite-later"
        >
          {words.later}
        </Button>
      </div>
    </aside>
  );
}
