import { withoutEdges } from "../shared/trim.js";

/**
 * The address of a calendar is typed by a person and fetched by our server, so it is checked
 * twice: here, for what it says (a web address on the public internet, not a page for guests),
 * and by the reader, for where it really leads.
 */

export type CalendarSite =
  | "airbnb"
  | "booking_com"
  | "vrbo"
  | "expedia"
  | "agoda"
  | "tripadvisor"
  | "holidu"
  | "google"
  | "outlook"
  | "icloud"
  | "other";

interface SiteFacts {
  name: string;
  /** Hosts that belong to it. */
  hosts: RegExp;
  /**
   * Whether its calendar has one word for a guest and another for nights the host closed.
   * Null when we do not know: then the calendar itself has to show it.
   */
  tellsApart: boolean | null;
  /** A calendar of the host's own: nobody books there. */
  own?: true;
  /** The channel this is when it is connected for real. */
  channel?: string;
  /** Pages guests see, which people paste by mistake. */
  guestPage?: RegExp;
}

const SITES: Readonly<Record<Exclude<CalendarSite, "other">, SiteFacts>> = {
  airbnb: {
    name: "Airbnb",
    hosts: /(^|\.)airbnb\.[a-z]{2,3}(\.[a-z]{2})?$/,
    tellsApart: true,
    channel: "airbnb",
    guestPage: /^\/(rooms|h|hosting|luxury)\//,
  },
  booking_com: {
    name: "Booking.com",
    hosts: /(^|\.)booking\.com$/,
    tellsApart: false,
    channel: "booking_com",
    guestPage: /^\/hotel\//,
  },
  vrbo: {
    name: "Vrbo",
    hosts: /(^|\.)(vrbo|homeaway|abritel|fewo-direkt|stayz|bookabach)\.[a-z]{2,3}(\.[a-z]{2})?$/,
    tellsApart: true,
    channel: "vrbo",
    guestPage: /^\/(\d+(ha|vb)?|[a-z-]*(rental|location|ferienwohnung)[a-z-]*\/.*)$/,
  },
  expedia: {
    name: "Expedia",
    hosts: /(^|\.)(expedia|hotels)\.[a-z]{2,3}(\.[a-z]{2})?$/,
    tellsApart: null,
    channel: "expedia",
  },
  agoda: { name: "Agoda", hosts: /(^|\.)agoda\.com$/, tellsApart: null },
  tripadvisor: {
    name: "Tripadvisor",
    hosts: /(^|\.)(tripadvisor|flipkey|holidaylettings|niumba|housetrip)\.[a-z]{2,3}(\.[a-z]{2})?$/,
    tellsApart: null,
  },
  holidu: {
    name: "Holidu",
    hosts: /(^|\.)(holidu|bookiply)\.[a-z]{2,3}(\.[a-z]{2})?$/,
    tellsApart: null,
  },
  google: {
    name: "Google Calendar",
    hosts: /(^|\.)calendar\.google\.com$/,
    tellsApart: null,
    own: true,
  },
  outlook: {
    name: "Outlook",
    hosts: /(^|\.)(outlook\.(live|office|office365)|office365)\.com$/,
    tellsApart: null,
    own: true,
  },
  icloud: { name: "iCloud", hosts: /(^|\.)icloud\.com$/, tellsApart: null, own: true },
};

export const CALENDAR_SITES = [...Object.keys(SITES), "other"] as readonly CalendarSite[];

/** The name people know a site by; for any other address, the address itself. */
export const calendarSiteName = (site: CalendarSite, host: string): string =>
  site === "other" ? host.replace(/^(www|ical|calendar|calendars)\./, "") : SITES[site].name;

export const siteTellsApart = (site: CalendarSite): boolean | null =>
  site === "other" ? null : SITES[site].tellsApart;

/** Whether guests book there: then it has to know which nights are taken here. */
export const siteSells = (site: CalendarSite): boolean => site === "other" || !SITES[site].own;

/** The channel a site is when it is connected for real, as `channelKey` names it. */
export const siteChannel = (site: CalendarSite): string | null =>
  site === "other" ? null : (SITES[site].channel ?? null);

export type AddressProblem =
  | "empty"
  | "not_address"
  /** Points into a private network, or at a bare number. */
  | "private"
  /** Carries a user name or a password. */
  | "credentials"
  /** The page guests see, not the calendar. */
  | "guest_page";

export type CalendarAddress =
  | { ok: true; url: string; host: string; site: CalendarSite }
  | { ok: false; problem: AddressProblem; site: CalendarSite | null };

/** Names that never lead to the public internet. */
const PRIVATE_NAMES =
  /(^|\.)(localhost|local|localdomain|internal|intranet|private|corp|home|lan|arpa|onion|invalid|test|example)$/;

/** A bare number, or a name for machines inside a network: no site is found there. */
const leadsInside = (host: string): boolean =>
  /^\[/.test(host) || /^[\d.]+$/.test(host) || PRIVATE_NAMES.test(host);

const hostOf = (url: URL): string => url.hostname.toLowerCase().replace(/\.$/, "");

/** Whether an address that another server gave us names a site on the public internet, over https. */
export function isPublicSite(url: URL): boolean {
  const host = hostOf(url);
  return (
    url.protocol === "https:" &&
    url.username === "" &&
    url.password === "" &&
    url.port === "" &&
    host.includes(".") &&
    !leadsInside(host)
  );
}

/** `webcal:` is https to a phone, and an address without a scheme gets one. */
function withScheme(typed: string): string {
  if (/^webcals?:\/\//i.test(typed)) return typed.replace(/^webcals?/i, "https");
  // "site.example:8443" begins like a scheme, but for the dot and the number behind it
  const siteWithPort = /^([^/:]+):\d/.exec(typed)?.[1]?.includes(".") ?? false;
  return /^[a-z][a-z0-9+.-]*:/i.test(typed) && !siteWithPort ? typed : `https://${typed}`;
}

/** What somebody pasted, as an address the reader may try. */
export function calendarAddress(raw: string): CalendarAddress {
  const typed = withoutEdges(raw.trim(), "<>\"'“”«»");
  const no = (problem: AddressProblem, site: CalendarSite | null = null): CalendarAddress => ({
    ok: false,
    problem,
    site,
  });
  if (typed === "") return no("empty");
  if (/\s/.test(typed)) return no("not_address");
  let url: URL;
  try {
    url = new URL(withScheme(typed));
  } catch {
    return no("not_address");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return no("not_address");
  if (url.username !== "" || url.password !== "") return no("credentials");
  const host = hostOf(url);
  if (leadsInside(host)) return no("private");
  if (!host.includes(".")) return no("not_address");
  if (url.port !== "") return no("private");
  const site = siteOf(host);
  if (
    site !== "other" &&
    SITES[site].guestPage?.test(url.pathname) &&
    !/ical|\.ics/i.test(url.href)
  )
    return no("guest_page", site);
  url.hash = "";
  return { ok: true, url: url.toString(), host, site };
}

export function siteOf(host: string): CalendarSite {
  for (const [site, facts] of Object.entries(SITES))
    if (facts.hosts.test(host)) return site as CalendarSite;
  return "other";
}

/**
 * Whether a number (what a name resolved to) is on the public internet. A reader asks this for
 * every connection it opens, so a public name that points at a private machine is not followed.
 */
export function isPublicAddress(ip: string): boolean {
  const v4 = ipv4(ip);
  if (v4) return publicV4(v4);
  const v6 = ipv6(ip);
  if (!v6) return false;
  const [a, b, c, d, e, f, g, h] = v6 as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const inner: V4 = [g >> 8, g & 255, h >> 8, h & 255];
  // an IPv4 number in disguise: mapped, or behind a NAT64 gateway
  if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0 && f === 0xffff) return publicV4(inner);
  if (a === 0x64 && b === 0xff9b && c === 0 && d === 0 && e === 0 && f === 0)
    return publicV4(inner);
  // 6to4 carries one too
  if (a === 0x2002) return publicV4([b >> 8, b & 255, c >> 8, c & 255]);
  // the rest of what is not handed out to the public: Teredo, benchmarking, ORCHID, documentation
  if (a === 0x2001 && (b < 0x200 || b === 0xdb8)) return false;
  if (a === 0x3fff && b < 0x1000) return false;
  return a >= 0x2000 && a <= 0x3fff;
}

type V4 = [number, number, number, number];

function ipv4(ip: string): V4 | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return null;
  const n = m.slice(1).map(Number) as V4;
  return n.every((x) => x <= 255) ? n : null;
}

function publicV4([a, b, c]: V4): boolean {
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b < 128) return false; // carrier networks
  if (a === 169 && b === 254) return false; // link-local, and where clouds keep their keys
  if (a === 172 && b >= 16 && b < 32) return false;
  if (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99)))
    return false;
  if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return false;
  return !(a === 203 && b === 0 && c === 113);
}

/** Eight groups, with `::` filled in and a dotted tail read. Null when it is no address. */
function ipv6(ip: string): number[] | null {
  let text = ip
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .split("%")[0]!;
  const tail = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (tail) {
    const v4 = ipv4(tail[2]!);
    if (!v4) return null;
    text = `${tail[1]!}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const groups = (s: string) => (s === "" ? [] : s.split(":"));
  const [head, rest] = [groups(halves[0]!), groups(halves[1] ?? "")];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  const all = [
    ...head,
    ...Array.from({ length: halves.length === 2 ? missing : 0 }, () => "0"),
    ...rest,
  ];
  if (all.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return all.map((g) => Number.parseInt(g, 16));
}
