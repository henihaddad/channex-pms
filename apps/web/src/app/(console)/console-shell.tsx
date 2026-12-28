"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "@/components/link";
import { usePathname } from "next/navigation";
import { SectionTabs, SectionTabsContext } from "@/components/ui";
import { OPEN_PALETTE_EVENT } from "@/components/ui/palette-event";
import { NavLink, type NavItem } from "./nav-link";

export interface NavSectionDef {
  item: NavItem;
  /** Destinations inside the section, shown as tabs under the page title. Actions belong on the page. */
  tabs: Array<{ href: string; label: string; count?: number }>;
  /** The first tab's label when it differs from the section's name ("Conversations" under Inbox). */
  firstTab?: string;
}

function inSection(pathname: string, s: NavSectionDef): boolean {
  const hit = (href: string) =>
    href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`);
  return hit(s.item.href) || s.tabs.some((t) => hit(t.href));
}

/**
 * A piece the layout draws on the server. It can arrive after the frame around it, and React then
 * takes it for a list item without a key when it stands among siblings; here it stands alone.
 */
const Slot = ({ children }: { children: ReactNode }) => <>{children}</>;

/**
 * The console frame (design canvas, November 2026): a dark rail of ten
 * destinations with Settings and the account at its foot, a white header with
 * the one search box, help, language, alerts and the primary action, and the
 * section's pages as tabs under the header. Below `lg` the rail becomes a
 * drawer, so a phone shows the work, not the menu.
 */
export function ConsoleShell({
  sections,
  footerSections,
  brand,
  footer,
  search,
  actions,
  banners,
  labels,
  bell,
  phoneTabs,
  children,
}: {
  sections: NavSectionDef[];
  /** Sections that live at the foot of the rail (Settings). */
  footerSections: NavSectionDef[];
  brand: ReactNode;
  footer: ReactNode;
  search: ReactNode;
  actions: ReactNode;
  banners: ReactNode;
  labels: {
    menu: string;
    close: string;
    sectionPages: string;
    more: string;
    search: string;
    skip: string;
  };
  /** The alerts bell, shown in the phone header as well. */
  bell: ReactNode;
  /** The phone's bottom bar (design canvas "Today — phone"); "More" opens the full menu. */
  phoneTabs: Array<{ href: string; label: string; badge?: number | undefined }>;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const drawer = useRef<HTMLDivElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  // the phone menu is a modal: focus moves in, Tab stays in (the page behind is inert), Escape
  // closes it and focus goes back to "More" (WCAG 2.4.3, 2.1.2)
  useEffect(() => {
    if (!open) return;
    const behind = page.current;
    const opener = moreButton.current;
    behind?.setAttribute("inert", "");
    drawer.current?.querySelector<HTMLElement>("a, button")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      behind?.removeAttribute("inert");
      opener?.focus();
    };
  }, [open]);

  // header and account menus are <details>: close them on navigation, Escape and outside clicks
  useEffect(() => {
    for (const d of document.querySelectorAll<HTMLDetailsElement>("details[open]"))
      if (d.closest("header, [data-menu]")) d.open = false;
  }, [pathname]);
  useEffect(() => {
    const openMenus = () =>
      [...document.querySelectorAll<HTMLDetailsElement>("details[open]")].filter((d) =>
        d.closest("header, [data-menu]"),
      );
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      for (const d of openMenus()) {
        d.open = false;
        d.querySelector("summary")?.focus();
      }
    };
    const onDown = (e: PointerEvent) => {
      for (const d of openMenus()) if (!d.contains(e.target as Node)) d.open = false;
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onDown);
    };
  }, []);

  const all = [...sections, ...footerSections];
  const current = all.find((s) => inSection(pathname, s));
  const tabs =
    current && current.tabs.length > 0
      ? [
          {
            href: current.item.href,
            label: current.firstTab ?? current.item.label,
            exact: true,
          },
          ...current.tabs,
        ]
      : null;
  const tabsEl = tabs ? <SectionTabs items={tabs} ariaLabel={labels.sectionPages} /> : null;

  const rail = (
    <>
      <Slot>{brand}</Slot>
      <nav className="scrollbar flex-1 overflow-y-auto px-3 pt-1 pb-4" aria-label="Main">
        <ul className="flex flex-col gap-0.5">
          {sections.map((s) => (
            <li key={s.item.href}>
              <NavLink {...s.item} inside={s === current} />
            </li>
          ))}
        </ul>
      </nav>
      <div className="flex flex-col gap-0.5 border-t border-border px-3 pt-2.5 pb-4">
        <ul className="flex flex-col gap-0.5">
          {footerSections.map((s) => (
            <li key={s.item.href}>
              <NavLink {...s.item} inside={s === current} />
            </li>
          ))}
        </ul>
        <Slot>{footer}</Slot>
      </div>
    </>
  );

  return (
    <div className="flex min-h-screen">
      <a
        href="#main"
        className="sr-only print:hidden focus:not-sr-only focus:fixed focus:start-2 focus:top-2 focus:z-[60] focus:rounded-control focus:bg-surface focus:px-3 focus:py-2 focus:text-sm focus:font-semibold focus:shadow-float"
        data-testid="skip-link"
      >
        {labels.skip}
      </a>
      {/* a plain box: the rail's <nav> is the landmark (a second one confused screen readers) */}
      <div
        className="dark sticky top-0 hidden h-screen w-[236px] shrink-0 flex-col bg-background text-foreground lg:flex print:hidden"
        data-theme="dark"
      >
        {rail}
      </div>

      {open ? (
        <div className="fixed inset-0 z-50 lg:hidden">
          <button
            type="button"
            aria-label={labels.close}
            className="absolute inset-0 bg-black/50"
            onClick={() => setOpen(false)}
          />
          <div
            ref={drawer}
            className="dark absolute inset-y-0 start-0 flex w-72 max-w-[85vw] flex-col bg-background text-foreground shadow-float"
            data-theme="dark"
            role="dialog"
            aria-modal="true"
            aria-label={labels.menu}
            data-testid="nav-drawer"
            onClick={(e) => {
              // any link in the drawer takes you somewhere: the drawer's job is done
              if ((e.target as HTMLElement).closest("a")) setOpen(false);
            }}
          >
            {rail}
          </div>
        </div>
      ) : null}

      <div ref={page} className="console-page flex min-w-0 flex-1 flex-col">
        <div className="bridge-rail h-[3px] w-full print:hidden" aria-hidden="true" />
        <header className="sticky top-0 z-30 border-b border-border bg-surface print:hidden">
          <div className="flex items-center gap-3 px-4 py-2.5 lg:hidden">
            <span className="min-w-0 flex-1 truncate font-display text-lg font-bold">
              {current?.item.label ?? ""}
            </span>
            <button
              type="button"
              onClick={() => window.dispatchEvent(new Event(OPEN_PALETTE_EVENT))}
              aria-label={labels.search}
              className="grid h-9.5 w-9.5 shrink-0 place-items-center rounded-full border border-border text-foreground"
              data-testid="phone-search"
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <circle cx="11" cy="11" r="7" />
                <path d="m20 20-3.5-3.5" />
              </svg>
            </button>
            <Slot>{bell}</Slot>
          </div>
          <div className="hidden items-center gap-4 px-8 py-2.5 lg:flex">
            <Slot>{search}</Slot>
            <span className="flex-1" />
            <Slot>{actions}</Slot>
          </div>
        </header>
        <main
          id="main"
          tabIndex={-1}
          className="console-main flex-1 px-4 pt-6 pb-24 outline-none lg:px-8 lg:pt-7 lg:pb-10 print:p-0"
        >
          <div className="flex w-full max-w-[1200px] flex-col gap-5 print:max-w-none">
            <div className="console-banners contents print:hidden">{banners}</div>
            {tabsEl ? <div className="section-tabs-top print:hidden">{tabsEl}</div> : null}
            <SectionTabsContext.Provider value={tabsEl}>{children}</SectionTabsContext.Provider>
          </div>
        </main>
        <nav
          aria-label={labels.menu}
          className="fixed inset-x-0 bottom-0 z-40 grid auto-cols-fr grid-flow-col border-t border-border bg-surface pb-[env(safe-area-inset-bottom)] lg:hidden print:hidden"
          data-testid="phone-tabs"
        >
          {phoneTabs.map((tab) => {
            const active =
              tab.href === "/"
                ? pathname === "/"
                : pathname === tab.href || pathname.startsWith(`${tab.href}/`);
            return (
              <Link
                key={tab.href}
                href={tab.href}
                aria-current={active ? "page" : undefined}
                className={`relative flex flex-col items-center gap-0.5 py-2 text-[11px] font-semibold ${active ? "text-accent" : "text-muted"}`}
              >
                <span
                  className={`h-1 w-6 rounded-full ${active ? "bg-accent" : "bg-transparent"}`}
                  aria-hidden="true"
                />
                {tab.label}
                {tab.badge ? (
                  <span className="absolute top-1 end-[calc(50%-1.75rem)] inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-badge px-1 text-[10px] font-bold text-badge-foreground">
                    {tab.badge}
                  </span>
                ) : null}
              </Link>
            );
          })}
          <button
            type="button"
            ref={moreButton}
            onClick={() => setOpen(true)}
            aria-expanded={open}
            aria-haspopup="dialog"
            className="flex flex-col items-center gap-0.5 py-2 text-[11px] font-semibold text-muted"
            data-testid="nav-menu"
          >
            <span className="h-1 w-6 rounded-full bg-transparent" aria-hidden="true" />
            {labels.more}
          </button>
        </nav>
      </div>
    </div>
  );
}
