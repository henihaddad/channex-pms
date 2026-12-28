import { sql, type SQL } from "drizzle-orm";
import { rawRows, type Tx } from "../tenant.js";
import { instantText } from "./guest-writing.js";

/** Which stay something was written about. */
export interface AboutStay {
  bookingId: string;
  propertyTitle: string;
  arrivalDate: string;
}

export interface StoryNote {
  id: string;
  /** The guest row it stands on; null for a note on one of their stays. */
  guestId: string | null;
  text: string;
  at: string;
  author: string | null;
  stay: AboutStay | null;
}

export interface StoryReview {
  id: string;
  /** The channel as reviews name it (core `providerCode`). */
  ota: string;
  /** Out of ten, as channels send it. */
  rating: number;
  text: string;
  answer: string | null;
  /** Airbnb: not shown to anybody before both have written. */
  hidden: boolean;
  at: string;
  stay: AboutStay | null;
}

export interface StoryTalk {
  threadId: string;
  provider: string;
  propertyTitle: string;
  /** Null as long as nobody has written. */
  lastAt: string | null;
  open: boolean;
  unread: number;
}

/**
 * What was written about a person, by them and with them, beside what they booked (spec 08 §8.12):
 * the latest first. Who may read which of the three is for the caller to know.
 */
export class GuestStory {
  private readonly rows: SQL;
  private readonly stays: SQL;

  constructor(
    private readonly tx: Tx,
    person: string,
  ) {
    this.rows = sql`(select g.id from guest g where g.id = ${person} or g.same_as = ${person})`;
    this.stays = sql`(select b.id from booking b where b.guest_id in ${this.rows})`;
  }

  /** What the team wrote down about them, before what it wrote about one of their stays. */
  async notes(): Promise<StoryNote[]> {
    const notes = await rawRows<Omit<StoryNote, "stay"> & AboutStayRow>(
      this.tx,
      sql`select n.id, case when n.subject_type = 'guest' then n.subject_id end as "guestId", n.body as text, ${instantText(sql`n.created_at`)} as at,
            (select u.name from "user" u where u.id = n.author_id) as author, b.id as "bookingId", p.title as "propertyTitle", b.arrival_date::text as "arrivalDate"
          from note n left join booking b on n.subject_type = 'booking' and b.id = n.subject_id left join property p on p.id = b.property_id
          where (n.subject_type = 'guest' and n.subject_id in ${this.rows}) or (n.subject_type = 'booking' and n.subject_id in ${this.stays})
          order by n.subject_type = 'guest' desc, n.created_at desc, n.id`,
    );
    return notes.map(withStay);
  }

  async reviews(): Promise<StoryReview[]> {
    const reviews = await rawRows<Omit<StoryReview, "stay"> & AboutStayRow>(
      this.tx,
      sql`select r.id, r.ota, r.rating, r.body as text, r.hidden, ${instantText(sql`coalesce(r.received_at, r.inserted_at)`)} as at,
            (select x.body from review_response x where x.review_id = r.id order by x.created_at desc limit 1) as answer,
            b.id as "bookingId", p.title as "propertyTitle", b.arrival_date::text as "arrivalDate"
          from review r join booking b on b.id = r.booking_id join property p on p.id = b.property_id
          where r.booking_id in ${this.stays} and r.erased_at is null order by coalesce(r.received_at, r.inserted_at) desc, r.id`,
    );
    return reviews.map(withStay);
  }

  async talks(): Promise<StoryTalk[]> {
    return rawRows<StoryTalk>(
      this.tx,
      sql`select t.id as "threadId", t.provider, p.title as "propertyTitle", ${instantText(sql`t.last_message_at`)} as "lastAt", t.state = 'open' as open, t.unread_count as unread
          from message_thread t join property p on p.id = t.property_id
          where (t.guest_id in ${this.rows} or t.booking_id in ${this.stays}) and t.erased_at is null
          order by t.last_message_at desc nulls last, t.id`,
    );
  }
}

interface AboutStayRow {
  bookingId: string | null;
  propertyTitle: string | null;
  arrivalDate: string | null;
}

const withStay = <T extends AboutStayRow>({
  bookingId,
  propertyTitle,
  arrivalDate,
  ...words
}: T): Omit<T, keyof AboutStayRow> & { stay: AboutStay | null } => ({
  ...words,
  stay:
    bookingId && propertyTitle && arrivalDate ? { bookingId, propertyTitle, arrivalDate } : null,
});
