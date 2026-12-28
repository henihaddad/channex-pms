"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { Permission } from "@pms/authz";
import { doorOf } from "@/lib/console-map";

/**
 * What whoever is signed in finds closed (spec 02 §2.4a): the pages that do not open for them, the
 * things they may not do. A convenience and never the control (RBAC-2): every loader and every
 * action asks again. There is none on the pages of guests and owners, and none for the owner of an
 * organization, who may do everything in it.
 */
interface Shut {
  pages: ReadonlySet<string>;
  rights: ReadonlySet<string>;
  /** "Your role can read this and not change it." */
  readOnly: string;
}
const Closed = createContext<Shut | null>(null);

/** Said once by the layout of the console, for every link, button and form inside. */
export function Doors({
  pages,
  rights,
  readOnly,
  children,
}: {
  pages: string[];
  rights: Permission[];
  readOnly: string;
  children: ReactNode;
}) {
  const shut = useMemo(
    () =>
      pages.length + rights.length > 0
        ? { pages: new Set(pages), rights: new Set(rights), readOnly }
        : null,
    [pages, rights, readOnly],
  );
  return <Closed value={shut}>{children}</Closed>;
}

/** Whether an address leads them to a refusal. */
export function useClosed(href: unknown): boolean {
  const pages = useContext(Closed)?.pages;
  if (!pages || typeof href !== "string" || !href.startsWith("/")) return false;
  const door = doorOf(href);
  return door !== null && pages.has(door);
}

/** Whether they may do a thing; for a component that decides by it. */
export function useMay(): (right: Permission) => boolean {
  const rights = useContext(Closed)?.rights;
  return (right) => !rights?.has(right);
}

/** What only means something to whoever can open a page: the words around a link to it, its card. */
export function WhenOpen({ href, children }: { href: string; children: ReactNode }) {
  return useClosed(href) ? null : children;
}

/** The part of a page that is only there to do something: the right is the one its action asks for. */
export function May({
  do: right,
  otherwise = null,
  children,
}: {
  do: Permission;
  otherwise?: ReactNode;
  children: ReactNode;
}) {
  return useMay()(right) ? children : otherwise;
}

/**
 * A form that everybody reads and some change. For the others it says so first, then come its
 * fields, closed but as easy to read as the rest (`.read-only` in globals.css), and no button but
 * the ones that show a choice. A page with several of them says it once: the others are `quiet`.
 * What only helps to read, such as the choice of another listing, stands outside of it.
 */
export function ReadOnly({
  unless,
  quiet,
  children,
}: {
  unless: Permission;
  quiet?: boolean;
  children: ReactNode;
}) {
  const hint = useContext(Closed)?.readOnly;
  if (useMay()(unless)) return children;
  return (
    <>
      {quiet ? null : <p className="pb-2 text-xs text-muted">{hint}</p>}
      <fieldset
        disabled
        className="read-only contents [&_button:not([aria-pressed])]:hidden"
        data-testid="read-only"
      >
        {children}
      </fieldset>
    </>
  );
}
