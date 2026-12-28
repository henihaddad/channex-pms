"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { announce, Button } from "@/components/ui";
import { sendBriefNowAction } from "./brief.actions";

/**
 * A mail exactly as it arrives, in a frame of its own: the console's styles don't reach into it,
 * nothing in it can run, and its links open beside this page.
 */
export function MailPreview({ title, html }: { title: string; html: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    const f = frame.current;
    if (!f) return;
    // as tall as the mail, so that a phone has one thing to scroll
    const fit = () => {
      const page = f.contentDocument?.documentElement;
      if (page) f.style.height = `${String(page.scrollHeight)}px`;
    };
    fit();
    f.addEventListener("load", fit);
    const width = new ResizeObserver(fit);
    width.observe(f);
    return () => {
      f.removeEventListener("load", fit);
      width.disconnect();
    };
  }, [html]);
  return (
    <iframe
      ref={frame}
      title={title}
      srcDoc={html.replace("<head>", '<head><base target="_blank">')}
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      className="block h-160 w-full rounded-control border border-border bg-white"
      data-testid="brief-preview"
    />
  );
}

/** This morning's to the reader's own address, to see it where it will be read. */
export function SendNow() {
  const t = useTranslations("brief");
  const [sent, setSent] = useState<string | null>(null);
  const [sending, start] = useTransition();
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <Button
        size="sm"
        variant="outline"
        disabled={sending}
        aria-busy={sending || undefined}
        data-testid="brief-now"
        onClick={() => {
          start(async () => {
            const r = await sendBriefNowAction();
            const said = r ? t("sentTo", { email: `\u2066${r.to}\u2069` }) : t("quietNow");
            setSent(said);
            announce(said);
          });
        }}
      >
        {sending ? t("sending") : t("sendNow")}
      </Button>
      {sent ? (
        <span className="text-xs text-muted" data-testid="brief-sent">
          {sent}
        </span>
      ) : null}
    </span>
  );
}
