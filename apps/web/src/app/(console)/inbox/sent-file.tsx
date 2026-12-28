"use client";

import { useEffect, useRef, useState } from "react";

export interface SentFileLabels {
  /** What the picture is to somebody who does not see it: "Photo from Ana". */
  photo: string;
  /** What a file without a name is called. */
  file: string;
  failed: string;
  again: string;
}

const Paperclip = () => (
  <svg
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    className="shrink-0"
  >
    <path d="m21 11.5-8.6 8.6a5.5 5.5 0 0 1-7.8-7.8l8.6-8.6a3.7 3.7 0 0 1 5.2 5.2l-8.6 8.6a1.8 1.8 0 0 1-2.6-2.6l7.9-7.9" />
  </svg>
);

/**
 * A file in a conversation (MSG-7): a photo is shown, and opens in full next to this page; anything
 * else is a download. When the channel does not hand it over, its name stays and can be tried again.
 */
export function SentFile({
  id,
  name,
  photo,
  labels,
}: {
  id: string;
  name: string;
  photo: boolean;
  labels: SentFileLabels;
}) {
  const img = useRef<HTMLImageElement>(null);
  const [failed, setFailed] = useState(false);
  const [tries, setTries] = useState(0);
  const href = `/api/v1/attachments/${id}`;

  // it can fail before the page listens
  useEffect(() => {
    const h = setTimeout(() => {
      const el = img.current;
      if (el?.complete && el.naturalWidth === 0) setFailed(true);
    }, 0);
    return () => clearTimeout(h);
  }, []);

  if (photo && !failed)
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener"
        className="mt-1.5 block w-fit max-w-full overflow-hidden rounded-xl"
        data-testid="sent-photo"
      >
        {/* a guest's photo, behind a permission: not for the image optimizer and its shared cache */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          ref={img}
          src={tries > 0 ? `${href}?try=${String(tries)}` : href}
          alt={labels.photo}
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
          className="h-52 max-w-full bg-default object-cover"
        />
      </a>
    );
  return (
    <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
      <a
        href={href}
        download={name || true}
        className="inline-flex max-w-full items-center gap-1.5 font-medium underline underline-offset-2"
        data-testid="sent-file"
      >
        <Paperclip />
        <bdi className="truncate">{name || labels.file}</bdi>
      </a>
      {photo ? (
        <span role="status" className="inline-flex flex-wrap items-center gap-x-2">
          {labels.failed}
          <button
            type="button"
            className="font-semibold underline underline-offset-2"
            onClick={() => {
              setTries((n) => n + 1);
              setFailed(false);
            }}
          >
            {labels.again}
          </button>
        </span>
      ) : null}
    </p>
  );
}
