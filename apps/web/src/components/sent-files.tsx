"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { cn } from "./ui/cn";

/** A file somebody sent with their words, or instead of them (spec 09 MSG-30). */
export interface SentFile {
  id: string;
  name: string;
  photo: boolean;
}

/**
 * What came with a message: photos as pictures that open in full beside this page, anything else
 * as a download. Several photos stand side by side, smaller.
 */
export function SentFiles({
  files,
  from,
  small = false,
}: {
  files: readonly SentFile[];
  /** Who sent them; null when we did. */
  from: string | null;
  small?: boolean;
}) {
  if (files.length === 0) return null;
  const height = small || files.length > 1 ? "h-28" : "h-52";
  return (
    <div className="mt-1.5 flex flex-wrap items-start gap-1.5 first:mt-0">
      {files.map((f) =>
        f.photo ? (
          <Photo key={f.id} file={f} from={from} height={height} />
        ) : (
          <Download key={f.id} file={f} />
        ),
      )}
    </div>
  );
}

const addressOf = (f: SentFile) => `/api/v1/attachments/${f.id}`;

function Photo({ file, from, height }: { file: SentFile; from: string | null; height: string }) {
  const t = useTranslations("inbox.file");
  const picture = useRef<HTMLImageElement>(null);
  const [failed, setFailed] = useState(false);
  const [tries, setTries] = useState(0);
  // it can have failed before this page listened
  useEffect(() => {
    const look = setTimeout(() => {
      if (picture.current?.complete && picture.current.naturalWidth === 0) setFailed(true);
    }, 0);
    return () => clearTimeout(look);
  }, []);
  const address = addressOf(file);

  if (failed)
    return (
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px]" role="status">
        <Download file={file} />
        <span>{t("failed")}</span>
        <button
          type="button"
          className="font-semibold underline underline-offset-2"
          onClick={() => {
            setTries((n) => n + 1);
            setFailed(false);
          }}
        >
          {t("again")}
        </button>
      </p>
    );
  return (
    <a
      href={address}
      target="_blank"
      rel="noopener"
      className="block w-fit max-w-full overflow-hidden rounded-xl"
      data-testid="sent-photo"
    >
      {/* a guest's photo, behind a right: not for the image optimizer and its shared cache */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        ref={picture}
        src={tries > 0 ? `${address}?try=${String(tries)}` : address}
        alt={from === null ? t("photoSent") : t("photoFrom", { name: from })}
        loading="lazy"
        decoding="async"
        onError={() => setFailed(true)}
        className={cn("max-w-full bg-default object-cover", height)}
      />
    </a>
  );
}

function Download({ file }: { file: SentFile }) {
  const t = useTranslations("inbox.file");
  return (
    <a
      href={addressOf(file)}
      download={file.name || true}
      className="inline-flex max-w-full items-center gap-1.5 text-[13px] font-medium underline underline-offset-2"
      data-testid="sent-file"
    >
      <Paperclip />
      <bdi className="truncate">{file.name || t("file")}</bdi>
    </a>
  );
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
