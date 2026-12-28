/**
 * The current page's tab in a row that scrolls sideways, brought to the middle of it: on a phone it
 * can be past the edge, and a row that shows no current tab does not say where one is.
 */
export function bringCurrentIntoRow(row: HTMLElement | null): void {
  const current = row?.querySelector('[aria-current="page"]')?.getBoundingClientRect();
  if (!row || !current || row.scrollWidth <= row.clientWidth) return;
  const box = row.getBoundingClientRect();
  row.scrollBy({ left: current.left + current.width / 2 - (box.left + box.width / 2) });
}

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
