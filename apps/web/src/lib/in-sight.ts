/**
 * A panel that opens upwards can end above the top of a phone's screen, with its first line under
 * the page's own header. Scrolls the page just enough to show it; does nothing when it fits.
 */
export function bringIntoSight(panel: HTMLElement | null): void {
  if (!panel) return;
  const header = document.querySelector("header.sticky")?.getBoundingClientRect();
  const top = panel.getBoundingClientRect().top;
  const under = (header && header.top <= 0 ? header.bottom : 0) + 8;
  if (top < under) window.scrollBy({ top: top - under });
}
