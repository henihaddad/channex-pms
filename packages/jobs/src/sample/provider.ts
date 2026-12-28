import {
  AuthorizationError,
  type AdapterDescriptor,
  type AriSnapshot,
  type BookingRevisionPage,
  type BookingRevisionPayload,
  type CallMeta,
  type ConnectivityProvider,
  type ImportedProperty,
  type LiveFeedEvent,
  type LiveFeedPage,
  type MappingOptions,
  type ProviderRef,
  type PushResult,
  type Readiness,
  type RemoteBookingPage,
  type RemoteChannel,
  type RemoteFile,
  type RemoteListing,
  type RemoteListingCalendar,
  type RemoteListingDetails,
  type ReviewPage,
  type TestResult,
  type ThreadPage,
} from "@pms/core";
import { sampleFile } from "./files.js";

/** What every screen says when a sample portfolio is asked to reach a real channel. */
export const SAMPLE_REFUSAL =
  "This is the sample portfolio: channels are not connected. Switch to your own workspace to connect one.";

const refuse = (): Promise<never> =>
  Promise.reject(new AuthorizationError(SAMPLE_REFUSAL, { sample: true }));

/**
 * The provider behind a sample portfolio (spec 12 §12.3b). It is the one place where "nothing
 * leaves the building" is decided:
 *
 * - what a person says (messages, review replies, that a guest never came) is accepted and goes
 *   nowhere, so the product behaves the way it will with a real guest;
 * - what the outside world would tell us (bookings, threads, reviews, requests) is always empty,
 *   and a photo a sample guest "sent" comes from here;
 * - anything that would create or change something at Channex or on a channel is refused.
 */
export class SampleProvider implements ConnectivityProvider {
  private ref(meta: CallMeta): ProviderRef {
    return { id: `sample:${meta.dedupeKey}` };
  }

  // ---- what a person does: accepted, delivered nowhere --------------------------------------------
  sendMessage(_m: unknown, meta: CallMeta): Promise<ProviderRef> {
    return Promise.resolve(this.ref(meta));
  }
  uploadAttachment(_a: unknown, meta: CallMeta): Promise<ProviderRef> {
    return Promise.resolve(this.ref(meta));
  }
  closeThread(): Promise<void> {
    return Promise.resolve();
  }
  respondToReview(): Promise<void> {
    return Promise.resolve();
  }
  reportBooking(): Promise<void> {
    return Promise.resolve();
  }
  reviewGuest(): Promise<void> {
    return Promise.resolve();
  }

  // ---- what the world would say: nothing ----------------------------------------------------------
  listBookingRevisions(): Promise<BookingRevisionPage> {
    return Promise.resolve({ revisions: [] });
  }
  ackBookingRevisions(): Promise<void> {
    return Promise.resolve();
  }
  listBookings(): Promise<RemoteBookingPage> {
    return Promise.resolve({ bookings: [] });
  }
  listThreads(): Promise<ThreadPage> {
    return Promise.resolve({ threads: [] });
  }
  downloadAttachment(ref: ProviderRef): Promise<RemoteFile> {
    const file = sampleFile(ref.id);
    return file ? Promise.resolve(file) : refuse();
  }
  listReviews(): Promise<ReviewPage> {
    return Promise.resolve({ reviews: [] });
  }
  listLiveFeed(): Promise<LiveFeedPage> {
    return Promise.resolve({ events: [] });
  }
  listChannels(): Promise<RemoteChannel[]> {
    return Promise.resolve([]);
  }
  readAri(): Promise<AriSnapshot> {
    return Promise.resolve({ availability: [], restrictions: [] });
  }

  // ---- anything that would exist outside: refused ---------------------------------------------------
  ensureGroup(): Promise<ProviderRef> {
    return refuse();
  }
  ensureProperty(): Promise<ProviderRef> {
    return refuse();
  }
  ensureRoomType(): Promise<ProviderRef> {
    return refuse();
  }
  ensureRatePlan(): Promise<ProviderRef> {
    return refuse();
  }
  ensureWebhook(): Promise<ProviderRef> {
    return refuse();
  }
  importProperty(): Promise<ImportedProperty> {
    return refuse();
  }
  pushAvailability(): Promise<PushResult> {
    return refuse();
  }
  pushRatesAndRestrictions(): Promise<PushResult> {
    return refuse();
  }
  getAdapterDescriptor(): Promise<AdapterDescriptor> {
    return refuse();
  }
  testConnection(): Promise<TestResult> {
    return refuse();
  }
  readChannelMappingOptions(): Promise<MappingOptions> {
    return refuse();
  }
  createChannel(): Promise<ProviderRef> {
    return refuse();
  }
  updateChannel(): Promise<void> {
    return refuse();
  }
  checkReadiness(): Promise<Readiness> {
    return refuse();
  }
  setChannelActive(): Promise<void> {
    return refuse();
  }
  deleteChannel(): Promise<void> {
    return refuse();
  }
  updatePropertySettings(): Promise<void> {
    return refuse();
  }
  createChannelSession(): Promise<{ token: string }> {
    return refuse();
  }
  createAirbnbConnectionLink(): Promise<{ url: string }> {
    return refuse();
  }
  listChannelListings(): Promise<RemoteListing[]> {
    return refuse();
  }
  getChannelListingDetails(): Promise<RemoteListingDetails> {
    return refuse();
  }
  getChannelListingCalendar(): Promise<RemoteListingCalendar> {
    return refuse();
  }
  mapListing(): Promise<ProviderRef> {
    return refuse();
  }
  removeMapping(): Promise<void> {
    return refuse();
  }
  loadFutureReservations(): Promise<void> {
    return refuse();
  }
  getBooking(): Promise<BookingRevisionPayload> {
    return refuse();
  }
  getBookingRevision(): Promise<BookingRevisionPayload> {
    return refuse();
  }
  resolveLiveFeedEvent(): Promise<LiveFeedEvent> {
    return refuse();
  }
}
