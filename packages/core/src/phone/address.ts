/**
 * The push services of the browsers people have: Chrome, Edge on Android, Samsung Internet, Opera
 * and Brave ring through Google, Firefox through Mozilla, Edge on Windows through Microsoft, and
 * Safari through Apple. An address anywhere else is not a phone, and nothing is sent there: it
 * comes from a browser, and our server would knock wherever it says (SSRF).
 */
const SERVICES = [
  /^(fcm|android)\.googleapis\.com$/,
  /^([a-z0-9-]+\.)*push\.services\.mozilla\.com$/,
  /^([a-z0-9-]+\.)+notify\.windows\.com$/,
  /^([a-z0-9-]+\.)+push\.apple\.com$/,
];

/** The address of a browser at its push service, or null when it is not one. */
export function pushAddress(raw: string): string | null {
  if (raw.length > 2_000) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.port !== "" || url.username !== "" || url.password !== "")
    return null;
  return SERVICES.some((s) => s.test(url.hostname)) ? url.href : null;
}

const DEVICES: readonly [RegExp, string][] = [
  [/iPhone|iPod/, "iPhone"],
  [/iPad/, "iPad"],
  [/Android/, "Android"],
  [/Windows/, "Windows"],
  // an iPad says it is a Mac; there is no way to tell from here
  [/Macintosh|Mac OS X/, "Mac"],
  [/CrOS/, "Chromebook"],
  [/Linux/, "Linux"],
];
const BROWSERS: readonly [RegExp, string][] = [
  [/SamsungBrowser\//, "Samsung Internet"],
  [/OPR\//, "Opera"],
  [/Edg(A|iOS)?\//, "Edge"],
  [/Firefox\/|FxiOS\//, "Firefox"],
  [/Chrome\/|CriOS\//, "Chrome"],
  [/Safari\//, "Safari"],
];

/** "Android · Chrome", "iPhone": how somebody recognises their own devices in a list. */
export function deviceName(userAgent: string): string {
  const find = (list: readonly [RegExp, string][]) => list.find(([r]) => r.test(userAgent))?.[1];
  const device = find(DEVICES);
  // every browser on an iPhone rings through the app on the Home Screen, so its name says nothing
  if (device === "iPhone" || device === "iPad") return device;
  return [device, find(BROWSERS)].filter((x) => x !== undefined).join(" · ") || "Browser";
}
