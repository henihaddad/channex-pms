"use client";

import { useRef, useState, type KeyboardEvent } from "react";
import { cn } from "@/components/ui";
import { Photo } from "./site";

export interface GalleryPhoto {
  id: string;
  src: string;
}

export interface GalleryWords {
  /** "All 12 photos" */
  all: string;
  /** "Photo {n} of {total}" */
  nth: string;
  close: string;
  next: string;
  previous: string;
}

/** Where each photo stands from a tablet on: as many tiles as there are photos, never an empty one. */
const MOSAIC: Record<number, { frame: string; tile: (i: number) => string }> = {
  1: { frame: "", tile: () => "" },
  2: { frame: "sm:grid-cols-2", tile: () => "" },
  3: {
    frame: "sm:grid-cols-[2fr_1fr] sm:grid-rows-2",
    tile: (i) => (i === 0 ? "sm:row-span-2" : ""),
  },
  4: {
    frame: "sm:grid-cols-[2fr_1fr_1fr] sm:grid-rows-2",
    tile: (i) => (i === 0 ? "sm:row-span-2" : i === 1 ? "sm:col-span-2" : ""),
  },
  5: {
    frame: "sm:grid-cols-[2fr_1fr_1fr] sm:grid-rows-2",
    tile: (i) => (i === 0 ? "sm:row-span-2" : ""),
  },
};

const ownWay = (el: HTMLElement) => (getComputedStyle(el).direction === "rtl" ? -1 : 1);

/** Which photo a strip shows: they are all as wide as the strip itself. */
const shownIn = (el: HTMLElement) =>
  el.clientWidth > 0 ? Math.round(Math.abs(el.scrollLeft) / el.clientWidth) : 0;

/**
 * The photos of a place (spec 10 §10.3; persona: the guest deciding where to stay). On a phone a
 * strip to swipe through with "3 / 12" on it, from a tablet on a mosaic, and a press opens them
 * all, one at a time, to swipe or to go through with the arrow keys. Every photo is a link to
 * itself and the strip scrolls by itself, so the photos are all there before the script is.
 */
export function Gallery({
  photos,
  title,
  seed,
  words,
  plain = false,
  className = "h-[260px] sm:h-[410px]",
}: {
  photos: GalleryPhoto[];
  title: string;
  /** What the tint hangs on while a place has no photo. */
  seed: string;
  words: GalleryWords;
  /** In a frame as high as its page nothing can fill the screen: a photo opens in a tab of its own. */
  plain?: boolean;
  /** The height, on a phone and from a tablet on. */
  className?: string;
}) {
  const box = useRef<HTMLDialogElement>(null);
  const large = useRef<HTMLDivElement>(null);
  const [swiped, setSwiped] = useState(0);
  const [open, setOpen] = useState(0);
  const total = photos.length;
  if (total === 0)
    return <Photo src={null} seed={seed} alt="" className="h-40 rounded-[18px] sm:h-60" />;
  const tiles = Math.min(total, 5);
  const mosaic = MOSAIC[tiles]!;
  const nth = (i: number) =>
    words.nth.replace("{n}", String(i + 1)).replace("{total}", String(total));

  const show = (i: number, smooth: boolean) => {
    const el = large.current;
    if (!el || i < 0 || i >= total) return;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollTo({
      left: ownWay(el) * i * el.clientWidth,
      behavior: smooth && !calm ? "smooth" : "instant",
    });
  };
  const openAt = (i: number) => {
    box.current?.showModal();
    setOpen(i);
    show(i, false);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const el = large.current;
    if (!el || (e.key !== "ArrowRight" && e.key !== "ArrowLeft")) return;
    e.preventDefault();
    show(shownIn(el) + (e.key === "ArrowRight" ? 1 : -1) * ownWay(el), true);
  };
  const side =
    "absolute top-1/2 hidden size-11 -translate-y-1/2 items-center justify-center rounded-full bg-white/15 text-xl hover:bg-white/30 disabled:opacity-30 sm:flex";
  return (
    <div className="relative" data-testid="gallery" data-photos={total}>
      <div
        className={cn(
          "scrollbar-none flex snap-x snap-mandatory overflow-x-auto overscroll-x-contain rounded-[18px] sm:grid sm:gap-2.5 sm:overflow-hidden",
          mosaic.frame,
          className,
        )}
        onScroll={(e) => setSwiped(shownIn(e.currentTarget))}
      >
        {photos.map((p, i) => (
          <a
            key={p.id}
            href={p.src}
            target="_blank"
            rel="noreferrer"
            aria-label={nth(i)}
            data-testid="gallery-photo"
            onClick={(e) => {
              // a click that asks for a tab of its own gets it
              if (plain || e.metaKey || e.ctrlKey || e.shiftKey) return;
              e.preventDefault();
              openAt(i);
            }}
            className={cn(
              "relative h-full w-full shrink-0 snap-center focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-white sm:min-h-0 sm:min-w-0 sm:shrink",
              i >= tiles && "sm:hidden",
              mosaic.tile(i),
            )}
          >
            <Photo
              src={p.src}
              seed={`${seed}${String(i)}`}
              alt={i === 0 ? title : ""}
              priority={i === 0}
              className={cn("size-full", i === 0 ? "sm:rounded-[18px]" : "sm:rounded-[14px]")}
            >
              {i === 4 && total > 5 ? (
                <span className="absolute inset-0 flex items-center justify-center bg-accent-soft/75 text-[13px] font-semibold text-accent-soft-foreground max-sm:hidden">
                  {words.all}
                </span>
              ) : null}
            </Photo>
          </a>
        ))}
      </div>
      {total > 1 ? (
        <span
          aria-hidden="true"
          dir="ltr"
          className="pointer-events-none absolute end-3 bottom-3 rounded-full bg-foreground/75 px-2.5 py-1 text-xs font-semibold text-white tabular-nums sm:hidden"
          data-testid="gallery-at"
        >
          {swiped + 1} / {total}
        </span>
      ) : null}

      <dialog
        ref={box}
        aria-label={title}
        onKeyDown={onKeyDown}
        className="m-0 h-dvh max-h-none w-full max-w-none flex-col bg-[#0b0f0e] p-0 text-white open:flex"
        data-testid="gallery-large"
      >
        <div className="flex items-center justify-between gap-4 py-2 ps-5 pe-2">
          <span className="text-sm tabular-nums" aria-live="polite">
            {nth(open)}
          </span>
          <form method="dialog">
            <button
              type="submit"
              className="flex size-11 items-center justify-center rounded-full text-xl hover:bg-white/15"
              aria-label={words.close}
              data-testid="gallery-close"
            >
              <span aria-hidden="true">✕</span>
            </button>
          </form>
        </div>
        <div className="relative min-h-0 flex-1">
          <div
            ref={large}
            onScroll={(e) => setOpen(shownIn(e.currentTarget))}
            className="scrollbar-none flex size-full snap-x snap-mandatory overflow-x-auto overscroll-contain"
          >
            {photos.map((p, i) => (
              <div
                key={p.id}
                className="flex size-full shrink-0 snap-center items-center justify-center pb-4 sm:px-20"
              >
                {/* eslint-disable-next-line @next/next/no-img-element -- photos live on the manager's storage, not a Next image loader */}
                <img
                  src={p.src}
                  alt={nth(i)}
                  loading="lazy"
                  decoding="async"
                  className="max-h-full max-w-full object-contain"
                />
              </div>
            ))}
          </div>
          {total > 1 ? (
            <>
              <button
                type="button"
                className={cn(side, "start-4")}
                aria-label={words.previous}
                disabled={open === 0}
                onClick={() => show(open - 1, true)}
              >
                <span aria-hidden="true" className="rtl:-scale-x-100">
                  ←
                </span>
              </button>
              <button
                type="button"
                className={cn(side, "end-4")}
                aria-label={words.next}
                disabled={open === total - 1}
                onClick={() => show(open + 1, true)}
                data-testid="gallery-next"
              >
                <span aria-hidden="true" className="rtl:-scale-x-100">
                  →
                </span>
              </button>
            </>
          ) : null}
        </div>
      </dialog>
    </div>
  );
}
