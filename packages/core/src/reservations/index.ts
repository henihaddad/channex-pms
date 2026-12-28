export type { BookingProjection, RevisionDiff, MappingState } from "./types.js";
export {
  ProjectionConflict,
  type BookingRepository,
  type StoredRevisionRef,
  type IngestAlerts,
} from "./ports.js";
export {
  isNewerThan,
  mappingStateOf,
  projectRevision,
  diffProjection,
  bookedNights,
} from "./projection.js";
export {
  ingestProperty,
  takeInMissing,
  applyOne,
  ackSweep,
  ACK_SWEEP_AFTER_MS,
  ACK_ALERT_AFTER_MS,
  ACK_SETTLES_MS,
  type IngestDeps,
  type IngestSummary,
  type MissingSummary,
} from "./ingest.js";
export { MemoryBookingRepository } from "./memory-repo.js";
export {
  balanceMinor,
  bookingBalance,
  nobodyCame,
  stayBill,
  stayChoices,
  stayStatus,
  stayPhase,
  checkinFormState,
  splitFullName,
  revisionEvent,
  spreadTotal,
  type BalanceState,
  type BalanceInput,
  type StayStatus,
  type StayPhase,
  type StayChoices,
  type CheckinFormState,
  type RevisionEvent,
} from "./front-office.js";
export {
  asKeptToday,
  customerIn,
  ofNobody,
  withGuest,
  withoutCard,
  withoutGuest,
  type StoredRevision,
} from "./at-rest.js";
export {
  bookingTerms,
  cancellingSteps,
  roomTerms,
  timeOfDay,
  toldWhenBooking,
  whereFrom,
  whoBooked,
  wishLines,
  type BookingTerms,
  type CancellingStep,
  type Told,
} from "./told.js";
export {
  anotherCardCame,
  arrivalDayEnds,
  channelListens,
  channelTalk,
  nextTryAt,
  noShowCertainUntil,
  otherCardBy,
  overtaken,
  readRefusal,
  remindersOf,
  reportWindow,
  whyNotTell,
  type ChannelTalk,
  type EarlierReport,
  type Reminder,
  type ReportKind,
  type ReportState,
  type SoldStay,
  type WhyNotTell,
} from "./channel-reports.js";
export { rankPlaces, type FreePlace, type StayNeeds } from "./places.js";
export { stayMovedMessage, type StayMoved } from "./moved-message.js";
export { keptMinor, priceMakeup, type NamedAmount, type PriceMakeup } from "./price-makeup.js";
