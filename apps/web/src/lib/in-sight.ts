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
 * A panel can open past the edge of the screen: upwards with its first line under the page's own
 * header, downwards with its last one under a phone's tabs. Scrolls the page just enough to show
 * it, the first line before the last; does nothing when it fits.
 */
export function bringIntoSight(panel: HTMLElement | null): void {
  if (!panel) return;
  const box = panel.getBoundingClientRect();
  const header = document.querySelector("header.sticky")?.getBoundingClientRect();
  const top = (header && header.top <= 0 ? header.bottom : 0) + 8;
  const tabs = document.querySelector("nav.fixed.bottom-0")?.getBoundingClientRect();
  const bottom = (tabs?.height ? tabs.top : window.innerHeight) - 8;
  if (box.top < top) window.scrollBy({ top: box.top - top });
  else if (box.bottom > bottom)
    window.scrollBy({ top: Math.min(box.bottom - bottom, box.top - top) });
}
