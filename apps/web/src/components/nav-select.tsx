"use client";

import { useOptimistic, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Select } from "@/components/ui";

/**
 * A choice between addresses the server worked out, such as the periods of a report: picking one
 * opens it and leaves the reader where they are. The control shows the new choice at once, before
 * the page under it has come.
 */
export function NavSelect({
  label,
  value,
  options,
  className,
  testId,
}: {
  label: string;
  value: string;
  options: ReadonlyArray<{ value: string; label: string; href: string }>;
  className?: string;
  testId?: string;
}) {
  const router = useRouter();
  const [shown, show] = useOptimistic(value);
  const [pending, start] = useTransition();
  return (
    <Select
      aria-label={label}
      aria-busy={pending}
      value={shown}
      onChange={(picked) => {
        const to = options.find((o) => o.value === picked);
        if (!to) return;
        start(() => {
          show(picked);
          router.push(to.href, { scroll: false });
        });
      }}
      options={options.map((o) => ({ value: o.value, label: o.label }))}
      {...(className ? { className } : {})}
      {...(testId ? { testId } : {})}
    />
  );
}
