"use client";

import { useOptimistic, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Select } from "@/components/ui";

/**
 * A filter that lives in the address, so that the page can be shared: choosing reads the list under
 * it again and leaves the reader where they are. The control shows the new choice at once.
 */
export function QuerySelect({
  name,
  value,
  label,
  options,
  className,
}: {
  /** The word in the address; the empty value takes it out. */
  name: string;
  value: string;
  label: string;
  options: ReadonlyArray<{ value: string; label: string }>;
  className?: string;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [shown, show] = useOptimistic(value);
  const [pending, start] = useTransition();
  return (
    <Select
      aria-label={label}
      aria-busy={pending}
      value={shown}
      onChange={(v) => {
        const next = new URLSearchParams(params.toString());
        if (v) next.set(name, v);
        else next.delete(name);
        // another list starts at its top again
        next.delete("limit");
        const query = next.toString();
        start(() => {
          show(v);
          router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
        });
      }}
      {...(className ? { className } : {})}
    >
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </Select>
  );
}
