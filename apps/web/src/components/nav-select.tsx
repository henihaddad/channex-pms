"use client";

import { useOptimistic, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Select } from "@/components/ui";

interface Choice {
  label: string;
  value: string;
  className?: string;
  testId?: string;
}

/** The control shows the new choice at once, before the page under it has come. */
function useOpening(value: string) {
  const [shown, show] = useOptimistic(value);
  const [pending, start] = useTransition();
  const open = (picked: string, go: () => void) =>
    start(() => {
      show(picked);
      go();
    });
  return { shown, pending, open };
}

/**
 * A choice between addresses the server worked out, such as the periods of a report: picking one
 * opens it and leaves the reader where they are.
 */
export function NavSelect({
  label,
  value,
  options,
  ...rest
}: Choice & { options: ReadonlyArray<{ value: string; label: string; href: string }> }) {
  const router = useRouter();
  const { shown, pending, open } = useOpening(value);
  return (
    <Select
      aria-label={label}
      aria-busy={pending}
      value={shown}
      onChange={(picked) => {
        const to = options.find((o) => o.value === picked);
        if (to) open(picked, () => router.push(to.href, { scroll: false }));
      }}
      options={options.map((o) => ({ value: o.value, label: o.label }))}
      {...rest}
    />
  );
}

/**
 * A filter that lives in the address, so that the page can be shared: choosing reads the list under
 * it again and leaves the reader where they are.
 */
export function QuerySelect({
  name,
  label,
  value,
  options,
  ...rest
}: Choice & {
  /** The word in the address; the empty value takes it out. */
  name: string;
  options: ReadonlyArray<{ value: string; label: string }>;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const { shown, pending, open } = useOpening(value);
  return (
    <Select
      aria-label={label}
      aria-busy={pending}
      value={shown}
      onChange={(picked) => {
        const next = new URLSearchParams(params.toString());
        if (picked) next.set(name, picked);
        else next.delete(name);
        const query = next.toString();
        open(picked, () =>
          router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false }),
        );
      }}
      options={[...options]}
      {...rest}
    />
  );
}
