import type { ConnectionState } from "./types.js";

export type Severity = "info" | "p2" | "p1";

/** CH-7: every alert names the property, the channel, the consequence and the next action. */
export interface Alert {
  severity: Severity;
  title: string;
  consequence: string;
  action: string;
}

export interface EventContext {
  propertyTitle: string;
  channelTitle: string;
  detail?: string;
  deadline?: string;
}

export function describeChannelEvent(type: string, ctx: EventContext): Alert {
  const where = `${ctx.propertyTitle} on ${ctx.channelTitle}`;
  switch (type) {
    case "disconnect_channel":
    case "disconnect_listing":
      return {
        severity: "p1",
        title: `${where} is disconnected`,
        consequence: "You are not selling on this channel until it is reconnected.",
        action: "Reconnect the channel.",
      };
    case "channel_removal_warning":
      // docs: Webhook Collection — an inactive connection is deleted 30 days after deactivation
      return {
        severity: "p1",
        title: `${where} will be removed${ctx.deadline ? ` on ${ctx.deadline}` : ""}`,
        consequence:
          "Channex deletes an inactive connection on that date, with its mappings; reconnecting later means mapping again.",
        action:
          ctx.detail ?? "Resume the connection if you still sell there, or remove it deliberately.",
      };
    case "property_removal_warning":
      // docs: Webhook Collection — a property with no active channel is removed by Channex
      return {
        severity: "p1",
        title: `${ctx.propertyTitle} will be removed from the channel manager${ctx.deadline ? ` on ${ctx.deadline}` : ""}`,
        consequence:
          "Its rates, availability and connections on Channex are deleted on that date; the property here stays but stops syncing.",
        action:
          ctx.detail ??
          "Connect and activate a channel for it, or archive it if it no longer sells.",
      };
    case "credentials_invalid":
    case "oauth_expired":
      return {
        severity: "p1",
        title: `${where}: credentials rejected`,
        consequence:
          "Rates and availability are no longer reaching the channel; the push queue for it is paused.",
        action: "Reconnect with valid credentials.",
      };
    case "rate_error":
      return {
        severity: "p2",
        title: `${where}: rate rejected`,
        consequence:
          ctx.detail ??
          "The channel refused a rate; the affected dates keep their previous price there.",
        action: "Fix the rate (often below the channel minimum) and it re-syncs automatically.",
      };
    case "messages_app_missing":
      // CXMSG-1: a silent empty inbox is a support ticket, so the gap is named with its remedy
      return {
        severity: "p2",
        title: `Messages are not enabled for ${ctx.propertyTitle} on ${ctx.channelTitle}`,
        consequence:
          "Guest conversations from Airbnb, Booking.com and Expedia are not reaching the inbox.",
        action:
          "In Channex, open the property's Applications and install Channex Messages; conversations appear within two minutes.",
      };
    case "readiness_regression":
      return {
        severity: "p2",
        title: `${where}: mapping gaps`,
        consequence: ctx.detail ?? "Some inventory is no longer mapped and will not sell.",
        action: "Open the mapping screen and close the listed gaps.",
      };
    case "reservations_refused":
      // CH-11: until they are here, their nights are offered everywhere else
      return {
        severity: "p1",
        title: `${ctx.channelTitle} did not hand over the reservations of ${ctx.propertyTitle}`,
        consequence:
          "Stays booked there before it was connected are missing here, and their nights still look free.",
        action:
          "Ask for them again on the connection's page, or block those nights in the calendar.",
      };
    case "reservations_by_hand":
      return {
        severity: "p2",
        title: `${ctx.channelTitle} does not hand over reservations made before it was connected`,
        consequence: `Stays of ${ctx.propertyTitle} already booked there are missing here, and their nights look free.`,
        action: "If there are any, block those nights in the calendar.",
      };
    case "drift":
      return {
        severity: "p2",
        title: `${where}: channel differs from our calendar`,
        consequence: ctx.detail ?? "Some cells on the channel do not match what we hold.",
        action: "Force a resync; the affected cells are re-pushed.",
      };
    case "sync_error":
      // docs: Webhook Collection — a sync error at the channel, e.g. occupancy_exceeds_max_persons
      return {
        severity: "p2",
        title: `${where}: the channel rejected an update${ctx.detail ? ` (${ctx.detail})` : ""}`,
        consequence: "The affected rates or availability did not reach the channel.",
        action: "Check the mapping (occupancy, rate) on the connection page and resync.",
      };
    case "channel_removed":
      return {
        severity: "p1",
        title: `${where} no longer exists on the channel manager`,
        consequence: "Nothing is selling there; bookings made on the channel are not reaching us.",
        action: "Connect the channel again from the Channels page.",
      };
    case "sync_warning":
      return {
        severity: "info",
        title: `${where}: sync warning`,
        consequence: ctx.detail ?? "The channel accepted the push with a warning.",
        action: "No action needed unless it repeats.",
      };
    default:
      return {
        severity: "info",
        title: `${where}: ${type.replace(/_/g, " ")}`,
        consequence: ctx.detail ?? "Informational event from the channel.",
        action: "None.",
      };
  }
}

export interface ConnectionHealth {
  id: string;
  state: ConnectionState;
  ready: boolean;
  failedCells: number;
  pendingCells: number;
  openP1: number;
  openP2: number;
  lastPushAt: string | null;
}

/** Worst first (spec 07 §7.4): the only thing a manager wants on this page is "what is broken". */
export function healthScore(h: ConnectionHealth): number {
  let s = 0;
  if (h.state === "error") s += 1000;
  if (h.state === "paused") s += 100;
  if (!h.ready) s += 500;
  s +=
    h.openP1 * 200 +
    h.openP2 * 50 +
    Math.min(h.failedCells, 100) * 2 +
    Math.min(h.pendingCells, 100) / 10;
  return s;
}

export function sortWorstFirst<T extends ConnectionHealth>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => healthScore(b) - healthScore(a) || a.id.localeCompare(b.id));
}
