"use client";

import { useTranslations } from "next-intl";
import { buttonClasses, cn } from "@/components/ui";
import type { Shot } from "./use-shots";

/** The photos of one thing: those the host has, and those on their way (paler until they arrive). */
export function Strip({
  token,
  kept,
  shots,
}: {
  token: string;
  kept: readonly string[];
  shots: readonly Shot[];
}) {
  const t = useTranslations("clean.photos");
  const fresh = shots.filter((s) => !s.id || !kept.includes(s.id));
  if (kept.length + fresh.length === 0) return null;
  const all = [
    ...kept.map((id) => ({ key: id, src: `/clean/${token}/photos/${id}`, sent: true })),
    ...fresh.map((s) => ({ key: String(s.n), src: s.url, sent: Boolean(s.id) })),
  ];
  return (
    <ul className="flex flex-wrap gap-2">
      {all.map((p, i) => (
        <li key={p.key}>
          <a href={p.src} target="_blank" rel="noreferrer" className="block rounded-xl">
            {/* eslint-disable-next-line @next/next/no-img-element -- a photo behind the cleaner's own link */}
            <img
              src={p.src}
              alt={t("alt", { n: i + 1 })}
              loading="lazy"
              data-testid="photo"
              data-sent={p.sent}
              className={cn(
                "size-16 rounded-xl border border-border object-cover",
                !p.sent && "opacity-50",
              )}
            />
          </a>
        </li>
      ))}
    </ul>
  );
}

/** Takes photos with the phone's camera, or picks some that were taken before. */
export function AddPhotos({
  label,
  text,
  many,
  strong,
  onFiles,
  testId,
}: {
  /** What a screen reader says: which thing the photo is of. */
  label: string;
  text: string;
  many?: boolean;
  /** Still needed: it stands out until there is one. */
  strong?: boolean;
  onFiles: (files: File[]) => void;
  testId: string;
}) {
  return (
    <label
      className={buttonClasses(
        strong ? "soft" : "secondary",
        "md",
        "min-h-11 cursor-pointer has-focus-visible:ring-2 has-focus-visible:ring-accent",
      )}
    >
      <Camera />
      <span aria-hidden="true">{text}</span>
      <input
        type="file"
        accept="image/*"
        multiple={many}
        className="sr-only"
        aria-label={label}
        data-testid={testId}
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          // the same photo can be picked again
          e.target.value = "";
          if (files.length > 0) onFiles(files);
        }}
      />
    </label>
  );
}

const Camera = () => (
  <svg viewBox="0 0 20 20" className="size-4.5" fill="none" aria-hidden="true">
    <path
      d="M7.2 4.5 6 6.2H3.8c-.7 0-1.3.6-1.3 1.3v7.2c0 .7.6 1.3 1.3 1.3h12.4c.7 0 1.3-.6 1.3-1.3V7.5c0-.7-.6-1.3-1.3-1.3H14l-1.2-1.7z"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinejoin="round"
    />
    <circle cx="10" cy="10.8" r="2.8" stroke="currentColor" strokeWidth="1.5" />
  </svg>
);
