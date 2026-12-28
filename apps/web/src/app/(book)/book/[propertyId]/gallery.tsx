"use client";

import { useRef, useState, type KeyboardEvent } from "react";
import { Photo } from "@/components/site";
import { cn } from "@/components/ui";

const round =
  "grid size-11 place-items-center rounded-full bg-white/15 text-white hover:bg-white/30 focus-visible:outline-2 focus-visible:outline-white";

/** An arrow that points the way the reader goes: mirrored in Arabic. */
function Arrow({ back }: { back?: boolean }) {
  return (
    <svg
      viewBox="0 0 16 16"
      className={cn("size-5", back ? "ltr:-scale-x-100" : "rtl:-scale-x-100")}
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m6 3 5 5-5 5" />
    </svg>
  );
}

/** Which slide of a strip fills it, in either reading direction. */
const slideOf = (strip: HTMLElement): number =>
  Math.round(Math.abs(strip.scrollLeft) / Math.max(1, strip.clientWidth));

/**
 * A place's photos (spec 10 §10.3): five at a glance on a wide screen, a strip to swipe on a
 * phone, and every one of them full size after a press. Nothing is loaded before it is needed
 * but the first, which is the page's largest paint.
 */
export function Gallery({
  photos,
  seed,
  names,
  words,
  enlarge = true,
}: {
  photos: string[];
  /** Tints the tiles of a place that has fewer photos, or none. */
  seed: string;
  /** What each photo is called for somebody who cannot see it. */
  names: string[];
  words: { photos: string; all: string; next: string; back: string; close: string };
  /** Off inside another site's page, where "full size" would be the size of that frame. */
  enlarge?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const strip = useRef<HTMLUListElement>(null);
  const large = useRef<HTMLUListElement>(null);
  const [at, setAt] = useState(0);
  // the large ones are fetched once somebody asks for them
  const [opened, setOpened] = useState(false);
  const count = photos.length;
  const show = (i: number, behavior: ScrollBehavior = "smooth") =>
    large.current?.children[i]?.scrollIntoView({ behavior, block: "nearest", inline: "center" });
  const open = (i: number) => {
    if (!enlarge || count === 0) return;
    setOpened(true);
    setAt(i);
    dialog.current?.showModal();
    requestAnimationFrame(() => show(i, "instant"));
  };
  const turn = (by: number) => show(Math.min(count - 1, Math.max(0, at + by)));
  const keys = (e: KeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
    turn((e.key === "ArrowRight") === rtl ? -1 : 1);
  };
  // the grid is drawn whole even when a place has fewer photos than tiles
  const tiles = Array.from({ length: Math.max(5, count) }, (_, i) => photos[i] ?? null);
  return (
    <section aria-label={words.photos} className="relative" data-testid="gallery">
      <ul
        ref={strip}
        onScroll={(e) => setAt(slideOf(e.currentTarget))}
        className="flex h-[260px] snap-x snap-mandatory [scrollbar-width:none] gap-2.5 overflow-x-auto max-sm:rounded-[18px] sm:grid sm:h-[410px] sm:grid-cols-[2fr_1fr_1fr] sm:grid-rows-2 sm:overflow-visible"
      >
        {tiles.map((src, i) => {
          const last = i === 4 && count > 5;
          const picture = (
            <Photo
              src={src}
              seed={i === 0 ? seed : `${seed}${i}`}
              alt={src ? (names[i] ?? "") : ""}
              priority={i === 0}
              className={cn("size-full", i === 0 ? "rounded-[18px]" : "rounded-[14px]")}
            >
              {last ? (
                <span className="absolute inset-x-2 bottom-2 rounded-full bg-surface px-3 py-1.5 text-center text-[13px] font-semibold text-foreground max-sm:hidden">
                  {words.all}
                </span>
              ) : null}
            </Photo>
          );
          return (
            <li
              key={i}
              className={cn(
                "w-full shrink-0 snap-center sm:w-auto",
                i === 0 && "sm:row-span-2",
                i > 4 && "sm:hidden",
                src === null && i > 0 && "max-sm:hidden",
              )}
            >
              {src && enlarge ? (
                <button
                  type="button"
                  onClick={() => open(i)}
                  className="block size-full cursor-zoom-in rounded-[18px]"
                  data-testid="open-photo"
                >
                  {picture}
                </button>
              ) : (
                picture
              )}
            </li>
          );
        })}
      </ul>
      {count > 1 ? (
        <span
          aria-hidden="true"
          dir="ltr"
          className="absolute end-3 bottom-3 rounded-full bg-black/65 px-2.5 py-1 text-xs font-semibold text-white tabular-nums sm:hidden"
        >
          {Math.min(count, at + 1)} / {count}
        </span>
      ) : null}
      <dialog
        ref={dialog}
        onKeyDown={keys}
        aria-label={words.photos}
        className="m-0 h-dvh max-h-none w-screen max-w-none bg-black/95 p-0 text-white backdrop:bg-black/80"
        data-testid="photo-viewer"
      >
        <div className="flex h-full flex-col">
          <div className="flex items-center justify-between px-4 py-3">
            <span aria-live="polite" className="text-sm font-semibold tabular-nums">
              <span className="sr-only">{names[at]}</span>
              <span aria-hidden="true" dir="ltr" data-testid="photo-at">
                {at + 1} / {count}
              </span>
            </span>
            <button
              type="button"
              className={round}
              onClick={() => dialog.current?.close()}
              aria-label={words.close}
            >
              <svg viewBox="0 0 16 16" className="size-5" aria-hidden="true" fill="none">
                <path
                  d="m4 4 8 8M12 4l-8 8"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                />
              </svg>
            </button>
          </div>
          <ul
            ref={large}
            onScroll={(e) => setAt(slideOf(e.currentTarget))}
            className="flex min-h-0 flex-1 snap-x snap-mandatory [scrollbar-width:none] overflow-x-auto"
          >
            {opened
              ? photos.map((src, i) => (
                  <li
                    key={i}
                    className="grid size-full shrink-0 snap-center place-items-center px-2"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element -- as in Photo */}
                    <img
                      src={src}
                      alt={names[i] ?? ""}
                      loading={Math.abs(i - at) < 2 ? "eager" : "lazy"}
                      className="max-h-full max-w-full rounded-lg object-contain"
                    />
                  </li>
                ))
              : null}
          </ul>
          <div className="flex items-center justify-center gap-4 px-4 py-4">
            <button
              type="button"
              className={cn(round, "disabled:opacity-30")}
              disabled={at === 0}
              onClick={() => turn(-1)}
              aria-label={words.back}
            >
              <Arrow back />
            </button>
            <button
              type="button"
              className={cn(round, "disabled:opacity-30")}
              disabled={at >= count - 1}
              onClick={() => turn(1)}
              aria-label={words.next}
              data-testid="photo-next"
            >
              <Arrow />
            </button>
          </div>
        </div>
      </dialog>
    </section>
  );
}
