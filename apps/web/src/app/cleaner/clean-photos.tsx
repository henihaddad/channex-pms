"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import type { CleanPhoto } from "@pms/db";
import { CameraIcon, Photos } from "@/components/photos";
import { announce, cn } from "@/components/ui";
import { pictureHere, shelve } from "@/lib/photo-shelf";
import { shrinkPhoto } from "@/lib/shrink-photo";
import { newId } from "./kept";
import { TAP } from "./phone";

/** What a photo is of: a step of the list, a problem, or with neither the home itself. */
export type PhotoOf = Pick<CleanPhoto, "itemKey" | "issueId">;
export const OF_HOME: PhotoOf = { itemKey: null, issueId: null };

/** Made small and kept on this phone until it is sent, and after that; null when it is no photo. */
async function take(file: File, of: PhotoOf): Promise<CleanPhoto | null> {
  const small = await shrinkPhoto(file);
  if (!small) return null;
  // one from the phone's album was taken earlier, and its clock may be ahead
  const at = Math.min(Date.now(), file.lastModified || Date.now());
  const photo = { ...of, id: newId(), takenAt: new Date(at).toISOString() };
  await shelve(photo.id, small);
  return photo;
}

/** The way to a photo: the camera for a step that has to be seen, else also what is there already. */
export function AddPhotos({
  of,
  room,
  label,
  name,
  camera = false,
  onTaken,
  testId,
}: {
  of: PhotoOf;
  /** How many more this clean may have. */
  room: number;
  label: string;
  /** For a screen reader, where the label alone does not say what is photographed. */
  name?: string;
  camera?: boolean;
  onTaken: (photo: CleanPhoto) => void;
  testId: string;
}) {
  const t = useTranslations("cleaner");
  const [busy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState("");
  const pick = async (files: File[]) => {
    if (files.length === 0) return;
    setBusy(true);
    let said = "";
    let added = 0;
    for (const file of files) {
      const photo = added < room ? await take(file, of) : null;
      if (photo) {
        added++;
        onTaken(photo);
      } else said = t(added < room ? "errors.notAPhoto" : "errors.tooManyPhotos");
    }
    setBusy(false);
    setTrouble(said);
    if (added > 0) announce(t("photoAdded", { n: added }));
  };
  return (
    <div className="flex flex-col items-start gap-1">
      <label
        className={cn(
          TAP,
          "inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-border-control px-3 text-xs font-medium focus-within:ring-2 focus-within:ring-accent hover:bg-default",
          busy && "opacity-60",
        )}
      >
        <CameraIcon className="size-4.5 shrink-0" />
        {label}
        <input
          type="file"
          accept="image/*"
          {...(camera ? { capture: "environment" as const } : { multiple: true })}
          className="sr-only"
          aria-label={name}
          aria-busy={busy}
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            // so that the same one can be chosen again after it was deleted
            e.target.value = "";
            void pick(files);
          }}
          data-testid={testId}
        />
      </label>
      {trouble ? (
        <p role="alert" className="text-xs text-danger">
          {trouble}
        </p>
      ) : null}
    </div>
  );
}

/** Where each picture comes from: this phone, which needs no signal, or else the office. */
function useSources(photos: readonly CleanPhoto[], at: string): Record<string, string> {
  const [sources, setSources] = useState<Record<string, string>>({});
  const ids = photos.map((p) => p.id).join(",");
  useEffect(() => {
    let left = false;
    for (const id of ids === "" ? [] : ids.split(","))
      void pictureHere(id).then((here) => {
        if (!left) setSources((was) => ({ ...was, [id]: here ?? `${at}/${id}` }));
      });
    return () => {
      left = true;
    };
  }, [ids, at]);
  return sources;
}

const NONE: ReadonlySet<string> = new Set();
/** Photos on the phone of whoever took them, or of whoever repairs what they show. */
export function MyPhotos({
  photos,
  of,
  at,
  zone,
  waits = NONE,
  onRemove,
  className,
}: {
  photos: readonly CleanPhoto[];
  /** What one shows, in words. */
  of: string | ((p: CleanPhoto) => string);
  /** Where the office shows them. */
  at: string;
  zone: string;
  /** What is still only on this phone. */
  waits?: ReadonlySet<string>;
  onRemove?: ((id: string) => void) | undefined;
  className?: string;
}) {
  const sources = useSources(photos, at);
  return (
    <Photos
      photos={photos.map((p) => ({
        ...{ id: p.id, takenAt: p.takenAt, src: sources[p.id] ?? null, waiting: waits.has(p.id) },
        of: typeof of === "string" ? of : of(p),
      }))}
      zone={zone}
      onRemove={onRemove}
      {...(className === undefined ? {} : { className })}
    />
  );
}
