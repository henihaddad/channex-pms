import { useEffect, useRef } from "react";

const MENU = "header, [data-menu]";
const openMenus = (): HTMLDetailsElement[] =>
  [...document.querySelectorAll<HTMLDetailsElement>("details[open]")].filter((d) =>
    d.closest(MENU),
  );

/**
 * Menus are `<details>`: they open and work without JavaScript. This closes them after going to
 * another page, on Escape (the focus goes back to what opened them) and on a click elsewhere.
 */
export function useClosingMenus(pathname: string): void {
  const at = useRef(pathname);
  useEffect(() => {
    // a menu that is open as its page opens was opened on purpose
    if (at.current === pathname) return;
    at.current = pathname;
    for (const d of openMenus()) d.open = false;
  }, [pathname]);
  useEffect(() => {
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
}
