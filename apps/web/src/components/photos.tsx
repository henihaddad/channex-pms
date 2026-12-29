"use client";

import { useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Dotted } from "@/components/dotted";
import { announce, Button, cn, Dialog } from "@/components/ui";
import { moment } from "@/lib/format";

export interface PhotoShown {
  id: string;
  /** Null while nobody knows yet where it comes from. */
  src: string | null;
  /** What it is of: a step of a list, the home, something broken. */
  of: string;
  takenAt: string;
  /** It is still on the phone that took it. */
  waiting?: boolean;
}

/**
 * Photos in a row, small (spec 08 OPS-8). Pressed, one is shown large, with what it is of and when
 * it was taken where the place is; the others are one step away.
 */
export function Photos({
  photos,
  zone,
  onRemove,
  forGood = false,
  className,
}: {
  photos: readonly PhotoShown[];
  zone: string;
  /** Left out where a photo stays. */
  onRemove?: ((id: string) => void) | undefined;
  /** Somebody else took it, and it cannot be taken again: asked first. */
  forGood?: boolean;
  className?: string;
}) {
  const t = useTranslations("photos");
  const [open, setOpen] = useState<string | null>(null);
  const at = photos.findIndex((p) => p.id === open);
  if (photos.length === 0) return null;
  return (
    <>
      <ul className={cn("flex flex-wrap gap-2", className)}>
        {photos.map((p, i) => (
          <li key={p.id}>
            <button
              type="button"
              onClick={() => setOpen(p.id)}
              aria-haspopup="dialog"
              aria-label={t("open", { of: p.of, n: i + 1, total: photos.length })}
              className={cn(
                "block size-16 cursor-pointer overflow-hidden rounded-control border border-border bg-default focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none",
                p.waiting && "border-dashed border-border-control",
              )}
              data-testid="photo"
              data-photo={p.id}
              data-waiting={p.waiting ? "1" : "0"}
            >
              <Picture
                key={p.src}
                src={p.src}
                alt=""
                className={cn("size-full object-cover", p.waiting && "opacity-60")}
              />
            </button>
          </li>
        ))}
      </ul>
      {at >= 0 ? (
        <Large
          photos={photos}
          at={at}
          zone={zone}
          onShow={setOpen}
          onRemove={onRemove}
          forGood={forGood}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </>
  );
}

function Large({
  photos,
  at,
  zone,
  onShow,
  onRemove,
  forGood,
  onClose,
}: {
  photos: readonly PhotoShown[];
  at: number;
  zone: string;
  onShow: (id: string) => void;
  onRemove: ((id: string) => void) | undefined;
  forGood: boolean;
  onClose: () => void;
}) {
  const t = useTranslations("photos");
  const ts = useTranslations("system");
  const locale = useLocale();
  const p = photos[at]!;
  const many = photos.length > 1;
  const [sure, setSure] = useState<string | null>(null);
  const step = (by: number) => {
    setSure(null);
    onShow(photos[(at + by + photos.length) % photos.length]!.id);
  };
  const remove = () => {
    // like an album: the next one takes its place, and with the last one it closes
    if (many) step(at === photos.length - 1 ? -1 : 1);
    else onClose();
    onRemove?.(p.id);
    announce(t("removed"));
  };
  // the first button would be "Delete", and somebody who presses Enter wants to be out again
  const out = useRef<HTMLButtonElement>(null);
  useEffect(() => out.current?.focus(), []);
  useEffect(() => {
    const press = (e: KeyboardEvent) => {
      if (!many || (e.key !== "ArrowRight" && e.key !== "ArrowLeft")) return;
      // the arrows point where they do on the page, also where that is read from the right
      step((e.key === "ArrowRight") === (document.dir !== "rtl") ? 1 : -1);
    };
    window.addEventListener("keydown", press);
    return () => window.removeEventListener("keydown", press);
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title={<span dir="auto">{p.of}</span>}
      description={
        <Dotted
          parts={[
            many && t("count", { n: at + 1, total: photos.length }),
            moment(p.takenAt, locale, zone),
            p.waiting && t("waiting"),
          ]}
        />
      }
      className="max-h-dvh w-[min(56rem,calc(100vw-1rem))]"
      testId="photo-large"
      footer={
        sure === p.id ? (
          <>
            <p className="me-auto self-center text-sm font-medium" role="alert">
              {t("sure")}
            </p>
            <Button autoFocus variant="secondary" onClick={() => setSure(null)}>
              {t("keep")}
            </Button>
            <Button variant="danger" onClick={remove} data-testid="photo-remove-sure">
              {t("remove")}
            </Button>
          </>
        ) : (
          <>
            {onRemove ? (
              <Button
                variant="danger"
                className="me-auto"
                onClick={() => (forGood ? setSure(p.id) : remove())}
                data-testid="photo-remove"
              >
                {t("remove")}
              </Button>
            ) : null}
            {many ? (
              <>
                <Arrow label={t("previous")} back onClick={() => step(-1)} />
                <Arrow label={t("next")} onClick={() => step(1)} />
              </>
            ) : null}
            <Button ref={out} variant="secondary" onClick={onClose}>
              {ts("close")}
            </Button>
          </>
        )
      }
    >
      <Picture
        key={p.id}
        src={p.src}
        alt={p.of}
        className="mx-auto max-h-[62dvh] min-h-24 max-w-full rounded-control object-contain"
      />
    </Dialog>
  );
}

function Arrow({
  label,
  onClick,
  back = false,
}: {
  label: string;
  onClick: () => void;
  back?: boolean;
}) {
  return (
    <Button variant="tertiary" onClick={onClick} aria-label={label} className="px-3">
      <svg
        viewBox="0 0 24 24"
        aria-hidden
        className={cn("size-4.5 rtl:-scale-x-100", back && "rotate-180")}
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="m9 6 6 6-6 6" />
      </svg>
    </Button>
  );
}

/** One picture; without a signal, or once it is no longer kept, a frame that says so. */
function Picture({ src, alt, className }: { src: string | null; alt: string; className: string }) {
  const t = useTranslations("photos");
  const [gone, setGone] = useState(false);
  if (src === null) return null;
  if (gone)
    return alt === "" ? (
      <CameraIcon className="m-auto size-6 text-muted" />
    ) : (
      <p className="rounded-control bg-default p-6 text-center text-sm text-muted">{t("gone")}</p>
    );
  return (
    // eslint-disable-next-line @next/next/no-img-element -- kept in the database, behind a right, or on the phone itself
    <img src={src} alt={alt} loading="lazy" onError={() => setGone(true)} className={className} />
  );
}

export function CameraIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 20 20" aria-hidden className={className} fill="none">
      <path
        d="M7.2 4.5 6 6.2H3.8c-.7 0-1.3.6-1.3 1.3v7.2c0 .7.6 1.3 1.3 1.3h12.4c.7 0 1.3-.6 1.3-1.3V7.5c0-.7-.6-1.3-1.3-1.3H14l-1.2-1.7z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <circle cx="10" cy="10.8" r="2.8" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}
