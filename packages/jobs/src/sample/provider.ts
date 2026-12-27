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
  type RemoteChannel,
  type RemoteListing,
  type RemoteListingCalendar,
  type RemoteListingDetails,
  type ReviewPage,
  type TestResult,
  type ThreadPage,
} from "@pms/core";

/** What every screen says when a sample portfolio is asked to reach a real channel. */
export const SAMPLE_REFUSAL =
  "This is the sample portfolio: channels are not connected. Switch to your own workspace to connect one.";

/** Not a promise on purpose: a refused call must be loud in tests too. */
function refuse(): never {
  throw new AuthorizationError(SAMPLE_REFUSAL, { sample: true });
}

/**
 * The provider behind a sample portfolio (spec 12 §12.3b). It is the one place where "nothing
 * leaves the building" is decided:
 *
 * - what a person says (messages, review replies) is accepted and goes nowhere, so the inbox
 *   behaves the way it will with a real guest;
 * - what the outside world would tell us (bookings, threads, reviews, requests) is always empty;
 * - anything that would create or change something at Channex or on a channel is refused.
 */
export class SampleProvider implements ConnectivityProvider {
  private ref(meta: CallMeta): ProviderRef {
    return { id: `sample:${meta.dedupeKey}` };
  }

  // ---- what a person does: accepted, delivered nowhere --------------------------------------------
  async sendMessage(_m: unknown, meta: CallMeta): Promise<ProviderRef> {
    return this.ref(meta);
  }
  async uploadAttachment(_a: unknown, meta: CallMeta): Promise<ProviderRef> {
    return this.ref(meta);
  }
  async closeThread(): Promise<void> {}
  async respondToReview(): Promise<void> {}
  async reviewGuest(): Promise<void> {}

  // ---- what the world would say: nothing ----------------------------------------------------------
  async listBookingRevisions(): Promise<BookingRevisionPage> {
    return { revisions: [] };
  }
  async ackBookingRevisions(): Promise<void> {}
  async listThreads(): Promise<ThreadPage> {
    return { threads: [] };
  }
  async listReviews(): Promise<ReviewPage> {
    return { reviews: [] };
  }
  async listLiveFeed(): Promise<LiveFeedPage> {
    return { events: [] };
  }
  async listChannels(): Promise<RemoteChannel[]> {
    return [];
  }
  async readAri(): Promise<AriSnapshot> {
    return { availability: [], restrictions: [] };
  }

  // ---- anything that would exist outside: refused ---------------------------------------------------
  async ensureGroup(): Promise<ProviderRef> {
    return refuse();
  }
  async ensureProperty(): Promise<ProviderRef> {
    return refuse();
  }
  async ensureRoomType(): Promise<ProviderRef> {
    return refuse();
  }
  async ensureRatePlan(): Promise<ProviderRef> {
    return refuse();
  }
  async ensureWebhook(): Promise<ProviderRef> {
    return refuse();
  }
  async importProperty(): Promise<ImportedProperty> {
    return refuse();
  }
  async pushAvailability(): Promise<PushResult> {
    return refuse();
  }
  async pushRatesAndRestrictions(): Promise<PushResult> {
    return refuse();
  }
  async getAdapterDescriptor(): Promise<AdapterDescriptor> {
    return refuse();
  }
  async testConnection(): Promise<TestResult> {
    return refuse();
  }
  async readChannelMappingOptions(): Promise<MappingOptions> {
    return refuse();
  }
  async createChannel(): Promise<ProviderRef> {
    return refuse();
  }
  async updateChannel(): Promise<void> {
    return refuse();
  }
  async checkReadiness(): Promise<Readiness> {
    return refuse();
  }
  async setChannelActive(): Promise<void> {
    return refuse();
  }
  async deleteChannel(): Promise<void> {
    return refuse();
  }
  async updatePropertySettings(): Promise<void> {
    return refuse();
  }
  async createChannelSession(): Promise<{ token: string }> {
    return refuse();
  }
  async createAirbnbConnectionLink(): Promise<{ url: string }> {
    return refuse();
  }
  async listChannelListings(): Promise<RemoteListing[]> {
    return refuse();
  }
  async getChannelListingDetails(): Promise<RemoteListingDetails> {
    return refuse();
  }
  async getChannelListingCalendar(): Promise<RemoteListingCalendar> {
    return refuse();
  }
  async mapListing(): Promise<ProviderRef> {
    return refuse();
  }
  async removeMapping(): Promise<void> {
    return refuse();
  }
  async loadFutureReservations(): Promise<void> {
    return refuse();
  }
  async getBooking(): Promise<BookingRevisionPayload> {
    return refuse();
  }
  async getBookingRevision(): Promise<BookingRevisionPayload> {
    return refuse();
  }
  async resolveLiveFeedEvent(): Promise<LiveFeedEvent> {
    return refuse();
  }
}
