import type { ReactNode } from "react";
import { switchOrgAction } from "@/app/(console)/shell.actions";

/**
 * The other organizations somebody belongs to, a press each (persona: an owner with two managers,
 * a cleaner who works for two companies). Nothing at all for the many who have one.
 */
export function OtherOrgs({
  orgs,
  current,
  label,
  className,
}: {
  orgs: ReadonlyArray<{ orgId: string; name: string }>;
  current: string | null;
  label: (name: string) => ReactNode;
  className?: string;
}) {
  return orgs
    .filter((o) => o.orgId !== current)
    .map((o) => (
      <form key={o.orgId} action={switchOrgAction}>
        <input type="hidden" name="orgId" value={o.orgId} />
        <button type="submit" className={className} data-testid="switch-org">
          {label(o.name)}
        </button>
      </form>
    ));
}
