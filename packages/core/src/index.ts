// @pms/core: the domain layer. Framework-free by rule (spec 14 §14.3, C1).
// shared/: value objects and primitives used by every module.
// <module>/: one directory per module of spec 04 §4.2, importable only via its index.

export { Money, CurrencyMismatchError, type Rounding } from "./shared/money.js";
export { addressLine, type PostalAddress } from "./shared/address.js";
export { placeName } from "./shared/place-name.js";
export { amountText, withSign } from "./shared/amount-text.js";
export { csvText, readCsv, type CsvCell, type CsvRow } from "./shared/csv.js";
export { xlsx, XLSX_TYPE, type Workbook, type WorkbookCell } from "./shared/xlsx.js";
export { firstOfMonth, frenchSpacing, plainDate, plainRange } from "./shared/typography.js";
export { withoutEnding } from "./shared/trim.js";
export { byText } from "./shared/order.js";
export { latinDigits } from "./shared/digits.js";
export { parseAmount } from "./shared/typed-amount.js";
export { callingCode, onlyCallingCode, phoneDigits, phoneText } from "./shared/phone.js";
export { qrPath } from "./shared/qr.js";
export { readLanguages, type Reads } from "./shared/reads.js";
export { LocalDate } from "./shared/local-date.js";
export { DateRange } from "./shared/date-range.js";
export {
  firstAfter,
  isTimeZone,
  isWithin,
  localTime,
  localToInstant,
  type Hours,
} from "./shared/zone-time.js";
export { zoneOfCountry } from "./shared/zone-of-country.js";
export { Occupancy, type OccupancyLimits } from "./shared/occupancy.js";
export { bookingReference, Id } from "./shared/id.js";
export { maskCardNumbers } from "./shared/card-number.js";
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
export * from "./operations/index.js";
export * from "./messaging/index.js";
export * from "./guides/index.js";
export * from "./guests/index.js";
export * from "./assistant/index.js";
export * from "./replies/index.js";
export * from "./triage/index.js";
export * from "./pricing/index.js";
export * from "./owners/index.js";
export * from "./analytics/index.js";
export * from "./booking-engine/index.js";
export * from "./platform/index.js";
export * from "./agent/index.js";
export * from "./mail/index.js";
export * from "./notify/index.js";
export * from "./calendar-links/index.js";
export * from "./opportunities/index.js";
