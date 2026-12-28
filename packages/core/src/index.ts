// @pms/core: the domain layer. Framework-free by rule (spec 14 §14.3, C1).
// shared/: value objects and primitives used by every module.
// <module>/: one directory per module of spec 04 §4.2, importable only via its index.

export { addressLine } from "./shared/address.js";
export { csvCell, csvLine } from "./shared/csv.js";
export { qrCode, qrPath } from "./shared/qr.js";
export { baseUrl, byCharacter, isMailAddress, trimEndOf, trimStartOf } from "./shared/text.js";
export { Money, CurrencyMismatchError, type Rounding } from "./shared/money.js";
export {
  clockIn,
  DAY_BEGINS_AT,
  dayIn,
  dayNumber,
  firstOfMonth,
  LocalDate,
} from "./shared/local-date.js";
export { DateRange } from "./shared/date-range.js";
export { Occupancy, type OccupancyLimits } from "./shared/occupancy.js";
export { bookingReference, Id } from "./shared/id.js";
export { SystemClock, FakeClock, type Clock } from "./shared/clock.js";
export { ok, err, DomainError, type Result } from "./shared/result.js";
export type { DomainEvent } from "./shared/domain-event.js";

export * from "./identity/index.js";
export * from "./audit/index.js";
export * from "./inventory/index.js";
export * from "./connectivity/index.js";
export * from "./reservations/index.js";
export * from "./properties/index.js";
export * from "./channels/index.js";
export * from "./calendar-links/index.js";
export * from "./operations/index.js";
export * from "./messaging/index.js";
export * from "./guides/index.js";
export * from "./replies/index.js";
export * from "./pricing/index.js";
export * from "./smart-pricing/index.js";
export * from "./opportunities/index.js";
export * from "./autopilot/index.js";
export * from "./upsells/index.js";
export * from "./check-in/index.js";
export * from "./owners/index.js";
export * from "./analytics/index.js";
export * from "./brief/index.js";
export * from "./phone/index.js";
export * from "./booking-engine/index.js";
export * from "./platform/index.js";
export * from "./agent/index.js";
