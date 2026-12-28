/** An address without the slashes at its end, so that a path can follow it. */
export function baseUrl(url: string): string {
  let end = url.length;
  while (end > 0 && url[end - 1] === "/") end--;
  return url.slice(0, end);
}
