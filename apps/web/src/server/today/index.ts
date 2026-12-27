/**
 * Today (spec 11 §11.2a): what needs somebody, each with the fix already worked out. These files
 * say what the fixes are and do them; nothing here is done without a person pressing a button,
 * and what a button did can be taken back.
 */
export type { ClashNeed } from "./clashes";
export {
  giveCleans,
  takeCleansBack,
  type CleanerPick,
  type CleanersNeed,
  type CleanView,
} from "./cleans";
export { answerGuest, waitingGuests, type GuestsNeed, type WaitingGuest } from "./guests";
export {
  emptyNightPrices,
  setEmptyNightPrices,
  type EmptyNightView,
  type EmptyPlace,
  type PricesNeed,
} from "./prices";
export { markStay, restoreStay, type StayStep, type TodayStay, type TodayStays } from "./stays";
export {
  loadTodayView,
  sendAgain,
  type RepairsNeed,
  type RoomsNeed,
  type SyncNeed,
  type TodayActivity,
  type TodayView,
  type UnmappedNeed,
} from "./view";
export type { Person } from "./week";
