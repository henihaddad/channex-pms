"use client";

import { useEffect, useRef, useState } from "react";
import { shrinkPhoto } from "@/lib/shrink-photo";
import type { Send } from "./use-outbox";

/** A photo just taken: on the screen at once, with its id as soon as the host has it. */
export interface Shot {
  n: number;
  /** The checklist item it proves, or "" for the home, or "!" for the problem being written down. */
  slot: string;
  url: string;
  id?: string;
}

export type ShotProblem = "notAPhoto" | "tooMany" | "gone" | "failed";

async function upload(token: string, jobId: string, slot: string, photo: Blob) {
  const query = new URLSearchParams({ job: jobId, ...(/^!?$/.test(slot) ? {} : { item: slot }) });
  const res = await fetch(`/clean/${token}/photos?${query.toString()}`, {
    method: "POST",
    headers: { "content-type": "image/jpeg" },
    body: photo,
  });
  if (res.ok) return (await res.json()) as { id: string };
  if (res.status === 404) return { problem: "gone" as const };
  if (res.status !== 422) return { problem: "failed" as const };
  const { code } = (await res.json()) as { code?: string };
  return { problem: code === "too_many" ? ("tooMany" as const) : ("notAPhoto" as const) };
}

/** The photos taken for one job since the page was opened, and how they get to the host. */
export function useShots(
  token: string,
  jobId: string,
  send: Send,
  onProblem: (p: ShotProblem) => void,
) {
  const [shots, setShots] = useState<Shot[]>([]);
  const count = useRef(0);
  const urls = useRef<string[]>([]);
  useEffect(() => {
    const made = urls.current;
    return () => made.forEach((url) => URL.revokeObjectURL(url));
  }, []);

  const forget = (n: number) => setShots((s) => s.filter((x) => x.n !== n));
  const take = async (slot: string, files: readonly File[]) => {
    for (const file of files) {
      const photo = await shrinkPhoto(file);
      if (!photo) {
        onProblem("notAPhoto");
        continue;
      }
      const n = ++count.current;
      const url = URL.createObjectURL(photo);
      urls.current.push(url);
      setShots((s) => [...s, { n, slot, url }]);
      void send(`photo:${jobId}:${String(n)}`, () => upload(token, jobId, slot, photo)).then(
        (r) => {
          if (r && "id" in r) setShots((s) => s.map((x) => (x.n === n ? { ...x, id: r.id } : x)));
          else {
            forget(n);
            onProblem(r?.problem ?? "failed");
          }
        },
        () => {
          forget(n);
          onProblem("failed");
        },
      );
    }
  };
  /** The photos of a problem belong to it once it has been told. */
  const clear = (slot: string) => setShots((s) => s.filter((x) => x.slot !== slot));
  return { shots, take, clear };
}
