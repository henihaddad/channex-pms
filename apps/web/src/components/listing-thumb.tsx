"use client";

import { useState } from "react";

/** A listing's cover photo, or a soft tile with its initial. */
export function ListingThumb({
  property,
}: {
  property: { photoUrl: string | null; title: string };
}) {
  /** A channel's photo address can stop working: the initial takes its place, not a broken picture. */
  const [broken, setBroken] = useState<string | null>(null);
  const { photoUrl } = property;
  return photoUrl && broken !== photoUrl ? (
    // eslint-disable-next-line @next/next/no-img-element -- remote listing photo, no loader configured
    <img
      // it may have failed before the page became interactive
      ref={(img) => {
        if (img?.complete && img.naturalWidth === 0) setBroken(photoUrl);
      }}
      onError={() => setBroken(photoUrl)}
      src={photoUrl}
      alt=""
      className="h-7 w-9 shrink-0 rounded-md object-cover"
      loading="lazy"
    />
  ) : (
    <span
      aria-hidden="true"
      className="flex h-7 w-9 shrink-0 items-center justify-center rounded-md bg-gradient-to-br from-accent-soft to-default text-xs font-semibold text-accent-soft-foreground"
    >
      {property.title.slice(0, 1).toUpperCase()}
    </span>
  );
}
