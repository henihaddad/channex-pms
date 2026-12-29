import { describe, expect, it } from "vitest";
import {
  CALENDAR_SITES,
  calendarAddress,
  calendarSiteName,
  isPublicAddress,
  isPublicSite,
  siteOf,
  siteSells,
} from "./address.js";

describe("the address of a calendar", () => {
  it.each([
    ["https://www.airbnb.com/calendar/ical/123.ics?s=abc", "airbnb"],
    ["  www.airbnb.co.uk/calendar/ical/123.ics?s=abc ", "airbnb"],
    ["webcal://p01-calendars.icloud.com/published/2/abc", "icloud"],
    ["https://ical.booking.com/v1/export?t=1234", "booking_com"],
    ["http://www.vrbo.com/icalendar/abc.ics", "vrbo"],
    ["https://www.abritel.fr/icalendar/abc.ics", "vrbo"],
    [
      "https://calendar.google.com/calendar/ical/x%40group.calendar.google.com/private-1/basic.ics",
      "google",
    ],
    ["https://cottages.example.org/feeds/7.ics", "other"],
  ])("takes %s", (raw, site) => {
    const a = calendarAddress(raw);
    expect(a).toMatchObject({ ok: true, site });
    expect(a.ok && a.url).toMatch(/^https?:\/\//);
  });

  it("does not believe a name that only looks like a site", () => {
    expect(siteOf("airbnb.com.evil.io")).toBe("other");
    expect(siteOf("notairbnb.com")).toBe("other");
    expect(siteOf("m.airbnb.com.br")).toBe("airbnb");
  });

  it.each([
    ["", "empty"],
    ["my calendar", "not_address"],
    ["ftp://files.example.org/a.ics", "not_address"],
    ["file:///etc/passwd", "not_address"],
    ["javascript:alert(1)", "not_address"],
    ["https://calendar", "not_address"],
    ["https://ana:secret@cottages.example.org/a.ics", "credentials"],
    ["http://localhost:3000/a.ics", "private"],
    ["http://127.0.0.1/a.ics", "private"],
    ["http://2130706433/a.ics", "private"],
    ["http://0x7f.1/a.ics", "private"],
    ["http://[::1]/a.ics", "private"],
    ["http://169.254.169.254/latest/meta-data", "private"],
    ["http://metadata.google.internal/computeMetadata", "private"],
    ["http://nas.local/a.ics", "private"],
    ["https://cottages.example.org:8443/a.ics", "private"],
  ])("refuses %s", (raw, problem) => {
    expect(calendarAddress(raw)).toMatchObject({ ok: false, problem });
  });

  it.each([
    ["https://files.example.org/a.jpg?signature=1", true],
    ["https://FILES.example.org./a.jpg", true],
    ["http://files.example.org/a.jpg", false],
    ["https://ana:secret@files.example.org/a.jpg", false],
    ["https://files.example.org:8443/a.jpg", false],
    ["https://169.254.169.254/latest/meta-data", false],
    ["https://metadata.google.internal/computeMetadata", false],
    ["https://storage/a.jpg", false],
    ["file:///etc/passwd", false],
  ])("follows another server to %s: %s", (url, follow) => {
    expect(isPublicSite(new URL(url))).toBe(follow);
  });

  it("recognises the page guests see", () => {
    expect(calendarAddress("https://www.airbnb.com/rooms/12345")).toEqual({
      ok: false,
      problem: "guest_page",
      site: "airbnb",
    });
    expect(calendarAddress("https://www.booking.com/hotel/pt/casa.html")).toMatchObject({
      problem: "guest_page",
    });
    expect(calendarAddress("https://www.vrbo.com/1234567ha")).toMatchObject({
      problem: "guest_page",
    });
  });

  it("knows a calendar of the host's own from a site where guests book", () => {
    expect(CALENDAR_SITES.filter((s) => !siteSells(s))).toEqual(["google", "outlook", "icloud"]);
  });

  it("names a site the way people do", () => {
    expect(calendarSiteName("booking_com", "ical.booking.com")).toBe("Booking.com");
    expect(calendarSiteName("other", "www.cottages.example.org")).toBe("cottages.example.org");
  });

  it.each([
    "8.8.8.8",
    "151.101.1.69",
    "172.15.0.1",
    "172.32.0.1",
    "2606:4700::6810:84e5",
    "2a00:1450:4001:82a::200e",
    "::ffff:8.8.8.8",
    "64:ff9b::808:808",
  ])("%s is public", (ip) => {
    expect(isPublicAddress(ip)).toBe(true);
  });

  it.each([
    "0.0.0.0",
    "10.1.2.3",
    "100.64.0.1",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "198.18.0.1",
    "224.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "fe80::1%eth0",
    "fd00:ec2::254",
    "ff02::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "64:ff9b::a00:1",
    "2002:7f00:1::",
    "2001:db8::1",
    "2001::1",
    "1.2.3",
    "300.1.1.1",
    "1:2:3",
    "g::1",
    "",
  ])("%s is not", (ip) => {
    expect(isPublicAddress(ip)).toBe(false);
  });
});
