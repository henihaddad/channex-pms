"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/** While an answer is on its way: look again every few seconds, for a minute. */
export function Refreshing({ active }: { active: boolean }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    let left = 12;
    const timer = setInterval(() => {
      if (left-- > 0) router.refresh();
      else clearInterval(timer);
    }, 5_000);
    return () => clearInterval(timer);
  }, [active, router]);
  return null;
}
