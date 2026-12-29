"use client";

import { useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import Link from "@/components/link";
import { Checkbox } from "@/components/ui";
import { languageName } from "@/lib/format";
import {
  AUTO_TRANSLATE,
  detectOnDevice,
  deviceAbility,
  translateOnDevice,
} from "@/lib/device-translator";
import { useRemembered } from "@/lib/use-remembered";
import { translateMessageAction } from "./assistant.actions";

interface Done {
  text: string;
  by: "model" | "device";
}

/**
 * A guest's message in the reader's language, under the original (spec 09 §9.3a). The browser's own
 * translator comes first when it has the language: nothing leaves the computer and nobody needs a
 * key. The connected model is asked only on a click, once per message, and its translation is kept
 * for everybody. Without one, the browser may have to fetch the language first.
 */
export function MessageTranslation({
  threadId,
  propertyId,
  messageId,
  body,
  language,
  stored,
  model,
  mayConnect,
}: {
  threadId: string;
  propertyId: string;
  messageId: string;
  body: string;
  /** What the message is written in, when its words say so. */
  language: string | null;
  stored: string | null;
  /** The connected model's name, when it may translate. */
  model: string | null;
  mayConnect: boolean;
}) {
  const t = useTranslations("replies.ai");
  const locale = useLocale();
  const [done, setDone] = useState<Done | null>(stored ? { text: stored, by: "model" } : null);
  const [state, setState] = useState<"idle" | "working" | "failed" | "cannot">("idle");
  const [loaded, setLoaded] = useState<number | null>(null);
  const [able, setAble] = useState(false);
  const [always, setAlways] = useRemembered(AUTO_TRANSLATE, false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // switched on for this computer, and the language is already here: no click needed
  useEffect(() => {
    if (done !== null || language === null || !always) return;
    void (async () => {
      if ((await deviceAbility(language, locale)) !== "available") return;
      const text = await translateOnDevice(body, language, locale);
      if (text && alive.current) setDone({ text, by: "device" });
    })();
  }, [done, always, language, locale, body]);

  // translating without being asked is the browser's job alone, so it is offered where it can
  const translated = done !== null;
  useEffect(() => {
    if (!translated || language === null) return;
    void deviceAbility(language, locale).then((a) => {
      if (alive.current) setAble(a !== "unavailable");
    });
  }, [translated, language, locale]);
  const switchAlways = (on: boolean) => {
    setAlways(on);
    // the click is what lets the browser fetch the language, so the next message is ready
    if (on && language) void translateOnDevice(body, language, locale);
  };

  const translate = async () => {
    setState("working");
    const from = language ?? (await detectOnDevice(body));
    const ability = from ? await deviceAbility(from, locale) : "unavailable";
    // a connected model answers in a second; fetching a language is for when there is none
    if (from && (ability === "available" || (ability !== "unavailable" && model === null))) {
      const text = await translateOnDevice(body, from, locale, (n) => {
        if (alive.current) setLoaded(n);
      });
      if (!alive.current) return;
      setLoaded(null);
      if (text) {
        setState("idle");
        setDone({ text, by: "device" });
        return;
      }
    }
    if (model === null) {
      setState("cannot");
      return;
    }
    try {
      const r = await translateMessageAction({ threadId, propertyId, messageId });
      if (!alive.current) return;
      if (r.ok) setDone({ text: r.text, by: "model" });
      setState(r.ok ? "idle" : "failed");
    } catch {
      if (alive.current) setState("failed");
    }
  };

  if (done)
    return (
      <div className="mt-2 border-t border-border pt-2" data-testid="translation">
        <p dir="auto" className="whitespace-pre-wrap wrap-anywhere">
          {done.text}
        </p>
        <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted">
          <span>
            {done.by === "device" ? t("onDevice") : t("byModel", { model: model ?? "AI" })}
          </span>
          {able ? (
            <Checkbox
              checked={always}
              onChange={switchAlways}
              className="text-[11px]"
              testId="translate-always"
            >
              {t("always")}
            </Checkbox>
          ) : null}
        </p>
      </div>
    );
  return (
    <div className="mt-1.5 text-xs">
      {state === "working" ? (
        <span role="status" className="text-muted">
          {loaded !== null && loaded < 1
            ? t("downloading", {
                language: languageName(language ?? locale, locale),
                percent: Math.round(loaded * 100),
              })
            : t("translating")}
        </span>
      ) : state === "cannot" ? (
        <span className="text-muted" data-testid="translate-cannot">
          {t("cannot")}{" "}
          {mayConnect ? (
            <Link href="/settings/assistant" className="font-semibold underline">
              {t("connect")}
            </Link>
          ) : null}
        </span>
      ) : (
        <>
          {state === "failed" ? <span className="text-danger">{t("translateFailed")} </span> : null}
          <button
            type="button"
            onClick={() => void translate()}
            className="font-semibold text-accent underline pointer-coarse:min-h-11"
            data-testid="translate-message"
          >
            {t("translate")}
          </button>
        </>
      )}
    </div>
  );
}
